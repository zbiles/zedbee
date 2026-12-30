import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execa } from "execa";
import { expect, onTestFinished } from "vitest";
import {
  createGitRepository,
  type TestGitRepository,
} from "../helpers/git-repository.js";

const packageRoot = resolve(import.meta.dirname, "../..");

const cliPath = join(packageRoot, "dist", "cli.js");

export const strictConfig = `${JSON.stringify({
  schemaVersion: 2,
  profile: "fast",
  checks: {
    formatting: "error",
    lint: "off",
    types: "off",
    cyclomaticComplexity: "off",
    readabilityComplexity: "off",
    structuralSecurity: "off",
    secrets: "off",
    duplication: "off",
    dependencyArchitecture: "off",
    deadCode: "off",
    reactCorrectness: "off",
    reactAccessibility: "off",
    vulnerabilities: "off",
  },
})}\n`;

export const weakConfig = `${JSON.stringify({
  schemaVersion: 2,
  profile: "fast",
  checks: { formatting: "off" },
})}\n`;

interface GitIdentity {
  readonly tree: string;
  readonly head: string;
  readonly refs: string;
  readonly status: string;
}

interface BaseFixture {
  readonly repository: TestGitRepository;
  readonly baseline: string;
  readonly target: string;
}

export type GitRepositoryView = Pick<TestGitRepository, "root" | "git">;

export interface JsonReport {
  readonly outcome: "pass" | "blocked" | "incomplete";
  readonly exitCode: 0 | 1 | 2;
  readonly mode: "index" | "base";
  readonly baseline: string | null;
  readonly target: string | null;
  readonly requestedBase?: string;
  readonly changedFileCount: number | null;
  readonly checks: readonly {
    readonly checkId: string;
    readonly findings: readonly {
      readonly location?: { readonly file: string };
    }[];
    readonly error?: { readonly code: string };
  }[];
}

export async function gitIdentity(
  repository: GitRepositoryView,
): Promise<GitIdentity> {
  const tree = await repository.git(["write-tree"]);
  const head = await repository.git(["rev-parse", "HEAD"]);
  const refs = await repository.git([
    "for-each-ref",
    "--format=%(refname)%00%(objectname)",
  ]);
  const status = await repository.git(["status", "--porcelain=v1", "-z"]);
  return {
    tree: tree.stdout,
    head: head.stdout,
    refs: refs.stdout,
    status: status.stdout,
  };
}

export async function temporaryDirectory(prefix: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix));
  onTestFinished(() => rm(path, { recursive: true, force: true }));
  return path;
}

export function runCli(
  repositoryRoot: string,
  args: readonly string[],
  environment: Readonly<Record<string, string>> = {},
) {
  // This harness owns/deletes long snapshot-only temporary roots. Persistent
  // service lifecycle is covered by the service and installed-package suites.
  return execa(
    process.execPath,
    [cliPath, ...args, ...(args[0] === "scan" ? ["--no-service"] : [])],
    {
      cwd: repositoryRoot,
      env: {
        ZEDBEE_NO_UPDATE_CHECK: "1",
        ...environment,
      },
      reject: false,
      stdin: "ignore",
    },
  );
}

export async function runBaseScan(
  repository: GitRepositoryView,
  baseRef: string,
  extraArgs: readonly string[] = [],
  environment: Readonly<Record<string, string>> = {},
) {
  const before = await gitIdentity(repository);
  const result = await runCli(
    repository.root,
    ["scan", "--base", baseRef, "--format", "json", ...extraArgs],
    environment,
  );
  expect(await gitIdentity(repository)).toEqual(before);
  return result;
}

export async function createBaseFixture(
  baselineConfig = strictConfig,
): Promise<BaseFixture> {
  const repository = await createGitRepository("zedbee-base-e2e-");
  await repository.write(
    "package.json",
    '{"name":"zedbee-base-e2e","private":true}\n',
  );
  await repository.write(".zedbeerc.jsonc", baselineConfig);
  await repository.write("src/existing.ts", "export const existing = true;\n");
  await repository.commitAll("baseline");
  const baseline = (await repository.git(["rev-parse", "HEAD"])).stdout;
  await repository.git(["switch", "--create", "feature"]);
  await repository.write("src/branch.ts", "export const branch={value:1}\n");
  await repository.commitAll("committed branch finding");
  const target = (await repository.git(["rev-parse", "HEAD"])).stdout;
  return { repository, baseline, target };
}

export async function expectNoSnapshots(snapshotRoot: string): Promise<void> {
  expect(
    (await readdir(snapshotRoot)).filter((entry) =>
      entry.startsWith("zedbee-snapshot-"),
    ),
  ).toEqual([]);
}
