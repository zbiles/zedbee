import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { expect, inject } from "vitest";
import { currentTestSignal } from "../helpers/current-test-signal.js";
import { oncePerRun } from "../helpers/once-per-run.js";
import { copyGitRepository } from "../helpers/git-repository.js";
import {
  installPackedFixture,
  packedTarball,
} from "../helpers/packed-install.js";

export const packageRoot = fileURLToPath(new URL("../..", import.meta.url));

export let packDirectory: string;

export let temporaryReportRoot: string;

export let tarballFiles: readonly string[];

export let installedNodeModules: string;

let installedRepositoryTemplate: string;

export function cancellationOptions(signal = currentTestSignal()): Readonly<{
  cancelSignal?: AbortSignal;
  killDescendants: false;
}> {
  return signal === undefined
    ? { killDescendants: false }
    : { cancelSignal: signal, killDescendants: false };
}

/** Installs the packed release and commits a repository that can use it. */
async function installPackagedCli(
  directory: string,
): Promise<{ nodeModules: string; repositoryTemplate: string }> {
  const installRoot = join(directory, "installed-fixture");
  await mkdir(installRoot);
  await writeFile(
    join(installRoot, "package.json"),
    '{"name":"zedbee-shared-e2e-install","private":true}\n',
  );
  await installPackedFixture(
    (await packedTarball(packageRoot)).path,
    packageRoot,
    installRoot,
    join(directory, "install-cache"),
    { cancelSignal: new AbortController().signal },
  );

  const repositoryTemplate = join(directory, "repository-template");
  await cp(inject("sharedGitTemplate"), repositoryTemplate, {
    recursive: true,
  });
  await Promise.all([
    writeFile(
      join(repositoryTemplate, "package.json"),
      JSON.stringify({
        name: "zedbee-e2e-fixture",
        version: "1.0.0",
        private: true,
      }),
    ),
    writeFile(join(repositoryTemplate, ".gitignore"), "node_modules\n"),
    writeFile(
      join(repositoryTemplate, "tsconfig.json"),
      '{"compilerOptions":{"strict":true},"include":["**/*.ts"]}\n',
    ),
    writeFile(
      join(repositoryTemplate, ".zedbeerc.jsonc"),
      '{"schemaVersion":2,"profile":"fast"}\n',
    ),
  ]);
  await execa("git", ["add", "--all"], {
    cwd: repositoryTemplate,
    stdin: "ignore",
  });
  await execa("git", ["commit", "--message", "fixture setup"], {
    cwd: repositoryTemplate,
    stdin: "ignore",
  });
  return {
    nodeModules: await realpath(join(installRoot, "node_modules")),
    repositoryTemplate,
  };
}

/**
 * Every packaged CLI test file shares one installation. Each file still has its
 * own temporary root, and so its own reports and its own default service.
 */
export async function preparePackagedCli(): Promise<void> {
  [packDirectory, temporaryReportRoot] = await Promise.all([
    mkdtemp(join(tmpdir(), "zedbee-pack-")),
    mkdtemp(join(tmpdir(), "zr-")),
  ]);
  temporaryReportRoot = await realpath(temporaryReportRoot);
  tarballFiles = (await packedTarball(packageRoot)).files;
  ({
    nodeModules: installedNodeModules,
    repositoryTemplate: installedRepositoryTemplate,
  } = await oncePerRun("packaged-cli", installPackagedCli));
}

export async function removePackagedCli(): Promise<void> {
  if (installedNodeModules !== undefined) {
    const stopped = await execa(
      process.execPath,
      [
        join(installedNodeModules, "zedbee", "dist", "cli.js"),
        "service",
        "stop",
        "--format",
        "json",
      ],
      {
        env: {
          TMPDIR: temporaryReportRoot,
          TMP: temporaryReportRoot,
          TEMP: temporaryReportRoot,
          NODE_OPTIONS: "",
          NODE_PATH: "",
        },
        reject: false,
        stdin: "ignore",
      },
    );
    expect(stopped.exitCode, stopped.stderr).toBe(0);
  }
  await Promise.all([
    rm(packDirectory, { recursive: true, force: true }),
    rm(temporaryReportRoot, { recursive: true, force: true }),
  ]);
  await expect(lstat(temporaryReportRoot)).rejects.toMatchObject({
    code: "ENOENT",
  });
}

export async function createInstalledRepository() {
  const repository = await copyGitRepository(installedRepositoryTemplate);
  await symlink(
    installedNodeModules,
    join(repository.root, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  return repository;
}

export async function runZedbee(
  repositoryRoot: string,
  format: "json" | "sarif" | "text" = "json",
  extraArguments: readonly string[] = [],
) {
  return execa(
    process.execPath,
    [
      join(repositoryRoot, "node_modules", "zedbee", "dist", "cli.js"),
      "scan",
      "--format",
      format,
      ...extraArguments,
    ],
    {
      cwd: repositoryRoot,
      env: {
        NODE_OPTIONS: undefined,
        NODE_PATH: undefined,
        TMPDIR: temporaryReportRoot,
        TMP: temporaryReportRoot,
        TEMP: temporaryReportRoot,
      },
      reject: false,
      stdin: "ignore",
      ...cancellationOptions(),
    },
  );
}

export async function runPackagedCli(
  repositoryRoot: string,
  arguments_: readonly string[],
) {
  return execa(
    process.execPath,
    [
      join(repositoryRoot, "node_modules", "zedbee", "dist", "cli.js"),
      ...arguments_,
    ],
    {
      cwd: repositoryRoot,
      env: {
        NODE_OPTIONS: undefined,
        NODE_PATH: undefined,
        TMPDIR: temporaryReportRoot,
        TMP: temporaryReportRoot,
        TEMP: temporaryReportRoot,
      },
      reject: false,
      stdin: "ignore",
      ...cancellationOptions(),
    },
  );
}

export async function temporaryJsonReports(
  directory = temporaryReportRoot,
): Promise<readonly string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(
    () => [],
  );
  const reports = await Promise.all(
    entries.map(async (entry): Promise<readonly string[]> => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return temporaryJsonReports(path);
      return entry.isFile() &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/u.test(
          entry.name,
        )
        ? [path]
        : [];
    }),
  );
  return reports.flat().sort();
}
