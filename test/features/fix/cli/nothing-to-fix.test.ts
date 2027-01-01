import { expect, it } from "vitest";
import { executeFixCommand } from "../../../../src/features/fix/cli/command.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { base, io } from "./command-fixture.js";

async function fixFormatting(staged?: string, unstaged?: string) {
  const repo = await createGitRepository("zedbee-nothing-to-fix-");
  await repo.write("package.json", '{"name":"app"}');
  await repo.write("index.js", "export const a = 1;\n");
  await repo.commitAll("baseline");
  if (staged !== undefined) {
    await repo.write("index.js", staged);
    await repo.git(["add", "."]);
  }
  if (unstaged !== undefined) await repo.write("index.js", unstaged);
  const terminal = io(false);
  await executeFixCommand(
    {
      ...base,
      cwd: repo.root,
      check: "formatting",
      format: "text",
      service: false,
      yes: true,
    },
    terminal,
  );
  return terminal.stdout.join("");
}

it("says to stage the files when nothing is staged", async () => {
  const output = await fixFormatting(undefined, "export const a   = 2\n");
  expect(output).toContain(
    "formatting: NOT APPLICABLE — No changes are staged.",
  );
  expect(output).toContain("Nothing is staged.");
  expect(output).toContain("run git add on the files you want fixed");
});

it("says there is nothing to fix when the staged code is fine", async () => {
  const output = await fixFormatting("export const a = 2;\n");
  expect(output).toContain(
    "There is nothing Zedbee can fix automatically in the staged changes.",
  );
  expect(output).not.toContain("Nothing is staged.");
});

it("points to the reasons when a check could not finish", async () => {
  const output = await fixFormatting("export const a = ;\n");
  expect(output).toContain("formatting: INCOMPLETE");
  expect(output).toContain(
    "No fixes can be applied yet. The reasons are listed above.",
  );
});
