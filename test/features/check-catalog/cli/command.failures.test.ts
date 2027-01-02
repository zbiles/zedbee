import { describe, expect, it } from "vitest";
import { executeChecksCommand } from "../../../../src/features/check-catalog/cli/command.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { terminal } from "./command-fixture.js";

async function checksFailure(cwd: string): Promise<string> {
  const io = terminal();
  const result = await executeChecksCommand(
    { cwd, format: "text", color: false },
    io,
  );
  expect(result.exitCode).toBe(2);
  return io.stderr.join("");
}

describe("executeChecksCommand", () => {
  it.each([
    { path: "package.json", contents: '{"name":', kind: "JSON" },
    { path: "pnpm-workspace.yaml", contents: "packages: [a\n", kind: "YAML" },
  ])(
    "names a staged $path it cannot read",
    async ({ path, contents, kind }) => {
      const repository = await createGitRepository();
      await repository.write("src/value.ts", "export const value = 1;\n");
      await repository.commitAll("baseline");
      await repository.write(path, contents);
      await repository.git(["add", "--", path]);

      expect(await checksFailure(repository.root)).toBe(
        [
          "Zedbee could not describe the configured checks.",
          `Zedbee could not inspect the staged snapshot. This file is not valid ${kind}.`,
          `Path: ${path}`,
          "Correct this file, stage it, then retry.",
          "",
        ].join("\n"),
      );
    },
  );

  it("asks for a merge conflict to be resolved", async () => {
    const repository = await createGitRepository();
    await repository.write("src/value.ts", "export const value = 1;\n");
    await repository.commitAll("baseline");
    await repository.git(["checkout", "-q", "-b", "other"]);
    await repository.write("src/value.ts", "export const value = 2;\n");
    await repository.commitAll("other");
    await repository.git(["checkout", "-q", "-"]);
    await repository.write("src/value.ts", "export const value = 3;\n");
    await repository.commitAll("ours");
    const pick = await repository.git(["cherry-pick", "other"]);
    expect(pick.exitCode).not.toBe(0);

    expect(await checksFailure(repository.root)).toContain(
      "Resolve the staged merge entries and try again.",
    );
  });
});
