import { expect, it } from "vitest";
import { executeChecksCommand } from "../../../../src/features/check-catalog/cli/command.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { terminal } from "./command-fixture.js";

async function notesFor(settings: object): Promise<string[]> {
  const repository = await createGitRepository("zedbee-unmatched-patterns-");
  await repository.write("package.json", '{"name":"fixture","private":true}\n');
  await repository.write("src/gen/api.gen.ts", "export const api = 1;\n");
  await repository.write("src/app.ts", "export const app = 1;\n");
  await repository.write(
    ".zedbeerc.jsonc",
    `${JSON.stringify({ schemaVersion: 2, ...settings })}\n`,
  );
  await repository.commitAll("baseline");
  const io = terminal();
  const { exitCode } = await executeChecksCommand(
    { cwd: repository.root, format: "json", color: false },
    io,
  );
  expect(exitCode).toBe(0);
  expect(() => JSON.parse(io.stdout.join("")) as unknown).not.toThrow();
  return io.stderr.join("").split("\n").filter(Boolean);
}

const note = (pattern: string, suggestion?: string) =>
  `The file pattern "${pattern}" in the settings matches no staged file.${
    suggestion === undefined ? "" : ` Did you mean "${suggestion}"?`
  }`;

it("points out patterns that match nothing and suggests ones that do", async () => {
  expect(
    await notesFor({
      overrides: [
        {
          files: ["src"],
          excludeFiles: ["*.gen.ts"],
          checks: { lint: "warn" },
        },
      ],
      exclusions: [
        { files: ["src/gen/"], checks: ["lint"], reason: "generated" },
        { files: ["gen"], checks: ["lint"], reason: "generated" },
        { files: ["old/**"], checks: ["lint"], reason: "gone" },
      ],
    }),
  ).toEqual([
    note("src", "src/**"),
    note("*.gen.ts", "**/*.gen.ts"),
    note("src/gen/", "src/gen/**"),
    note("gen", "**/gen/**"),
    note("old/**"),
  ]);
});

it("stays quiet about patterns that match, ignore-file lines and generated ones", async () => {
  expect(
    await notesFor({
      overrides: [
        { files: ["src/**"], checks: { lint: "warn" } },
        {
          files: ["old/**"],
          checks: { formatting: { settings: { semi: false } } },
          generated: "prettier-copy",
        },
      ],
      exclusions: [
        { files: ["**/*.gen.ts"], checks: ["lint"], reason: "generated" },
        {
          syntax: "gitignore",
          basePath: ".",
          files: ["# comment", "coverage/"],
          checks: ["formatting"],
          reason: "ignored",
        },
      ],
    }),
  ).toEqual([]);
});

it("lists at most ten", async () => {
  const notes = await notesFor({
    overrides: [
      {
        files: Array.from({ length: 12 }, (_, index) => `gone-${index}/**`),
        checks: { lint: "warn" },
      },
    ],
  });
  expect(notes).toHaveLength(11);
  expect(notes.at(-1)).toBe("2 more file patterns match no staged file.");
});
