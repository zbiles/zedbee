import { rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { buildFixPlan } from "../../../../src/features/fix/domain/build-plan.js";
import { composeExactFixes } from "../../../../src/features/fix/domain/exact-edits.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const OUTDATED = "Unstaged changes mean this fix may no longer be right.";

/** Stages one file, edits it further, and returns what `fix lint` would do. */
async function fixLint(staged: string, working: string) {
  const repository = await createGitRepository("zedbee-fix-unstaged-");
  await repository.write("package.json", '{"name":"fixture","private":true}\n');
  await repository.write(
    "tsconfig.json",
    '{"compilerOptions":{"strict":true,"types":[]},"include":["src"]}\n',
  );
  await repository.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "recommended",
      checks: {
        ...Object.fromEntries(CHECK_IDS.map((id) => [id, "off"])),
        lint: {
          severity: "error",
          rules: { "prefer-const": "error", "no-extra-semi": "error" },
        },
      },
    }),
  );
  await repository.commitAll("baseline");
  await repository.write("src/a.ts", staged);
  await repository.git(["add", "--all"]);
  await repository.write("src/a.ts", working);
  const plan = await buildFixPlan({
    repositoryRoot: repository.root,
    selectedChecks: ["lint"],
  });
  const edits = plan.candidates.flatMap((candidate) =>
    candidate.kind === "exact-file" ? candidate.edits : [],
  );
  return {
    text: composeExactFixes(staged, working, edits),
    skipped: plan.publicPlan.items.flatMap(({ reason }) => reason ?? []),
  };
}

const total =
  "let total = 1;\nexport function get(): number {\n  return total;\n}\n";

it("skips a fix that an unstaged line makes wrong", async () => {
  const working = `${total}export function add(): void {\n  total += 1;\n}\n`;
  expect(await fixLint(total, working)).toEqual({
    text: working,
    skipped: [OUTDATED],
  });
});

it("keeps a fix that is still right beside unstaged lines", async () => {
  const working = `// Note\n${total}export const other = 2;\n`;
  expect(await fixLint(total, working)).toEqual({
    text: working.replace("let", "const"),
    skipped: [],
  });
});

it("recognizes a fix whose neighboring code changed", async () => {
  const staged = "export const value = 1;;\n";
  expect(await fixLint(staged, `${staged}export const other = 2;\n`)).toEqual({
    text: "export const value = 1;\nexport const other = 2;\n",
    skipped: [],
  });
});

it("skips fixes for a file whose unstaged edits do not parse", async () => {
  const working = `${total}export function (\n`;
  expect(await fixLint(total, working)).toEqual({
    text: working,
    skipped: [OUTDATED],
  });
});

it("fixes the other files when one is missing from disk", async () => {
  const repository = await createGitRepository("zedbee-fix-missing-");
  await repository.write("package.json", '{"name":"fixture","private":true}\n');
  await repository.commitAll("baseline");
  await repository.write("good.ts", "export const a   = 1;\n");
  await repository.write("gone.ts", "export const b   = 1;\n");
  await repository.git(["add", "--all"]);
  await rm(join(repository.root, "gone.ts"));
  const plan = await buildFixPlan({
    repositoryRoot: repository.root,
    selectedChecks: ["formatting"],
  });
  expect(plan.candidates.map(({ file }) => file)).toEqual(["good.ts"]);
  expect(plan.publicPlan.files).toMatchObject([
    { path: "gone.ts", status: "skipped", hasUnstagedChanges: true },
    { path: "good.ts", status: "applicable" },
  ]);
  expect(plan.publicPlan.files[0]!.reasons).toEqual([
    "The working file is missing.",
  ]);
});

it.each([
  ["a replaced word", total, total.replace("let", "const")],
  [
    "a removed character",
    "export const value = 1;;\n",
    "export const value = 1;\n",
  ],
  [
    "a fix beside later edits",
    total,
    `// Note\n${total.replace("let", "const")}export const other = 2;\n`,
  ],
])(
  "does not report %s as a conflict the second time",
  async (_, staged, working) => {
    expect(await fixLint(staged, working)).toEqual({
      text: working,
      skipped: [],
    });
  },
);
