import { expect, it } from "vitest";
import { executeChecksCommand } from "../../../../src/features/check-catalog/cli/command.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { terminal } from "./command-fixture.js";

const NOTE =
  'Changes to ".zedbeerc.jsonc" are not staged, so they are not used here. Stage the file to use them.\n';

async function repositoryWithSettings(staged: string | undefined) {
  const repository = await createGitRepository("zedbee-unstaged-settings-");
  await repository.write("package.json", '{"name":"fixture","private":true}\n');
  if (staged !== undefined) await repository.write(".zedbeerc.jsonc", staged);
  await repository.commitAll("baseline");
  return {
    save: (settings: string) => repository.write(".zedbeerc.jsonc", settings),
    describeChecks: async () => {
      const io = terminal();
      const { exitCode } = await executeChecksCommand(
        { cwd: repository.root, format: "json", color: false },
        io,
      );
      return { exitCode, errors: io.stderr.join("") };
    },
  };
}

it("says when edited settings are not staged, and stays quiet otherwise", async () => {
  const { save, describeChecks } = await repositoryWithSettings(
    '{\n"schemaVersion": 2\n}\n',
  );
  expect(await describeChecks()).toEqual({ exitCode: 0, errors: "" });

  await save('{\r\n"schemaVersion": 2\r\n}\r\n');
  expect(await describeChecks()).toEqual({ exitCode: 0, errors: "" });

  await save('{ "schemaVersion": 2, "profile": "fast" }\n');
  expect(await describeChecks()).toEqual({ exitCode: 0, errors: NOTE });
});

it("says when a new settings file was never staged", async () => {
  const { save, describeChecks } = await repositoryWithSettings(undefined);
  expect(await describeChecks()).toEqual({ exitCode: 0, errors: "" });

  await save('{ "schemaVersion": 2 }\n');
  expect(await describeChecks()).toEqual({ exitCode: 0, errors: NOTE });
});

it("says so when the mistake is already corrected but not staged", async () => {
  const { save, describeChecks } = await repositoryWithSettings(
    '{ "schemaVersion": 2, "check": {} }\n',
  );
  await save('{ "schemaVersion": 2 }\n');

  const { exitCode, errors } = await describeChecks();
  expect(exitCode).toBe(2);
  expect(errors).toContain("(check): unknown setting.");
  expect(errors).toContain(NOTE);
});
