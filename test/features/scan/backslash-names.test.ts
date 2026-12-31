import {
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCommandExecutor } from "../../../src/features/service/index.js";
import { runScan } from "../../../src/features/scan/domain/run-scan.js";
import {
  createGitRepository,
  type TestGitRepository,
} from "../../helpers/git-repository.js";

let repository: TestGitRepository;
let temporary: string;

beforeEach(async () => {
  repository = await createGitRepository("zedbee-backslash-");
  await repository.write("package.json", '{"name":"fixture","private":true}\n');
  await repository.write(
    "tsconfig.json",
    '{"compilerOptions":{"strict":true,"types":[]},"include":["*.ts"]}\n',
  );
  await repository.write("ab.ts", "export {};\n");
  await repository.commitAll("start");
  temporary = await mkdtemp(
    join(await realpath(tmpdir()), "zedbee-backslash-tmp-"),
  );
  vi.stubEnv("TMPDIR", temporary);
});
afterEach(() => vi.unstubAllEnvs());

/** Scans as the command does, and lists the snapshots left behind. */
async function scan() {
  const executor = createCommandExecutor(false);
  try {
    const report = await runScan({
      repositoryRoot: repository.root,
      cache: false,
      executor,
    });
    const errors = report.checks.flatMap(({ error }) => error ?? []);
    const left = (await readdir(temporary)).filter((name) =>
      name.startsWith("zedbee-snapshot-"),
    );
    return { errors, left, outcome: report.outcome };
  } finally {
    await executor.close();
  }
}

// Windows treats a backslash as a folder separator, so no such name exists.
describe.skipIf(process.platform === "win32")("backslash names", () => {
  it.each(["a\\b.ts", "a\\b.md", "folder\\name/value.ts"])(
    "names the staged file %s and removes the snapshot",
    async (name) => {
      await mkdir(join(repository.root, "folder\\name"));
      await repository.write(name, "export const a = 1;\n");
      await repository.git(["add", "--all"]);
      const { errors, left } = await scan();
      expect(errors).toMatchObject([
        {
          code: "UNSUPPORTED_FILE_NAME",
          message: `Zedbee cannot check ${name} because its path contains a backslash.`,
        },
      ]);
      expect(left).toEqual([]);
    },
  );

  it("scans the commit that renames the file", async () => {
    await repository.write("a\\b.ts", "export const a = 1;\n");
    await repository.commitAll("baseline");
    await rename(
      join(repository.root, "a\\b.ts"),
      join(repository.root, "renamed.ts"),
    );
    await repository.git(["add", "--all"]);
    const { errors, left, outcome } = await scan();
    expect(errors).toEqual([]);
    expect(outcome).not.toBe("incomplete");
    expect(left).toEqual([]);
  });

  it.each(["a\\b.ts", "a\\b.md"])(
    "scans the commit that deletes %s",
    async (name) => {
      await repository.write(name, "export const a = 1;\n");
      await repository.commitAll("baseline");
      await rm(join(repository.root, name));
      await repository.git(["add", "--all"]);
      expect(await scan()).toMatchObject({ errors: [], left: [] });
    },
  );

  it("scans beside a committed document with such a name", async () => {
    await repository.write("a\\b.md", "# Title\n");
    await repository.commitAll("baseline");
    await repository.write("ab.ts", "export const a = 1;\n");
    await repository.git(["add", "--all"]);
    expect(await scan()).toMatchObject({ errors: [], left: [] });
  });

  it("removes the snapshot when no worker could have read it", async () => {
    await repository.write("ab.ts", "export const a = 1;\n");
    await repository.git(["add", "--all"]);
    const executor = createCommandExecutor(false);
    const broken = {
      ...executor,
      prepare: () => {
        throw new Error("no service");
      },
    };
    await runScan({
      repositoryRoot: repository.root,
      cache: false,
      executor: broken,
    });
    await executor.close();
    expect(await readdir(temporary)).toEqual([]);
  });
});
