import { rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runScan } from "../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../helpers/git-repository.js";

const NAME = "tab\there.js";
const SOURCE = "export const value = 1;\n";

async function repositoryWithName() {
  const repository = await createGitRepository("zedbee-control-names-");
  await repository.write(
    ".zedbeerc.jsonc",
    '{ "schemaVersion": 2, "profile": "fast" }\n',
  );
  await repository.write(
    "package.json",
    '{ "name": "names", "private": true }\n',
  );
  await repository.commitAll("base");
  await repository.write(NAME, SOURCE);
  await repository.git(["add", "--all"]);
  const scan = async () => {
    await repository.git(["add", "--all"]);
    return runScan({
      repositoryRoot: repository.root,
      merge: "auto",
      mergeEnvironment: {},
      cache: false,
    });
  };
  return { repository, path: join(repository.root, NAME), scan };
}

// Windows allows no control characters in file names.
it.skipIf(process.platform === "win32")(
  "names a new file that has a control character in its name",
  async () => {
    const { scan } = await repositoryWithName();
    const report = await scan();
    expect(report.exitCode).toBe(2);
    expect(report.checks[0]?.error).toMatchObject({
      code: "UNSUPPORTED_FILE_NAME",
      message: expect.stringContaining("tab<U+0009>here.js"),
    });
  },
);

it.skipIf(process.platform === "win32")(
  "lets such a file be deleted or renamed",
  async () => {
    const { repository, path, scan } = await repositoryWithName();
    await repository.commitAll("odd name");
    await rename(path, join(repository.root, "plain.js"));
    expect(await scan()).toMatchObject({ exitCode: 0, changedFileCount: 1 });
    await rm(join(repository.root, "plain.js"));
    expect((await scan()).exitCode).toBe(0);
  },
);

it.skipIf(process.platform === "win32")(
  "counts such a file when its deletion is the only change",
  async () => {
    const { repository, path, scan } = await repositoryWithName();
    await repository.commitAll("odd name");
    await rm(path);
    const report = await scan();
    expect(report).toMatchObject({
      exitCode: 0,
      changedFileCount: 1,
      changeSummary: { deleted: 1 },
    });
  },
);

it.skipIf(process.platform === "win32")(
  "names an unchanged source file that stops the checks",
  async () => {
    const { repository, scan } = await repositoryWithName();
    await repository.commitAll("odd name");
    await repository.write("other.js", SOURCE);
    expect((await scan()).checks[0]?.error).toMatchObject({
      code: "UNSUPPORTED_FILE_NAME",
      message: expect.stringContaining("tab<U+0009>here.js"),
    });
  },
);
