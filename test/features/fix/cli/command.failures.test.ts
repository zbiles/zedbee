import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { executeFixCommand } from "../../../../src/features/fix/cli/command.js";
import { executeScanCommand } from "../../../../src/features/scan/cli/command.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { io } from "./command-fixture.js";

afterEach(() => vi.unstubAllEnvs());

async function fixFailure(cwd: string): Promise<string> {
  const terminal = io();
  await expect(
    executeFixCommand(
      {
        cwd,
        yes: true,
        format: "text",
        color: false,
        animations: false,
        service: false,
      },
      terminal,
    ),
  ).resolves.toBe(2);
  expect(terminal.stdout.join("")).toBe("");
  return terminal.stderr.join("");
}

it("says that the configuration is invalid", async () => {
  const repository = await createGitRepository("zedbee-fix-bad-config-");
  await repository.write(".zedbeerc.jsonc", '{"schemaVersion":2,"nope":1}\n');
  await repository.git(["add", "--all"]);

  expect(await fixFailure(repository.root)).toBe(
    [
      "Zedbee could not complete the managed fix.",
      "Issue: CONFIG INVALID — Invalid Zedbee configuration at .zedbeerc.jsonc:1:20 (nope): unknown setting. Supported settings include schemaVersion, profile, checks, overrides, exclusions, reporting, git, failOnIncomplete.",
      "Remediation: Correct .zedbeerc.jsonc, stage it, and try again.",
      "",
    ].join("\n"),
  );
});

it("says that merge conflicts are unresolved", async () => {
  const repository = await createGitRepository("zedbee-fix-unmerged-");
  await repository.write("a.ts", "export const a = 0;\n");
  await repository.commitAll("base");
  await repository.git(["checkout", "-qb", "other"]);
  await repository.write("a.ts", "export const a = 1;\n");
  await repository.commitAll("other");
  await repository.git(["checkout", "-q", "-"]);
  await repository.write("a.ts", "export const a = 2;\n");
  await repository.commitAll("ours");
  await repository.git(["merge", "other"]).catch(() => undefined);

  expect(await fixFailure(repository.root)).toContain(
    "Remediation: Resolve the staged merge entries and try again.",
  );
});

it("names the staged file it cannot read", async () => {
  const repository = await createGitRepository("zedbee-fix-binary-");
  await repository.write("a.ts", "export const a = 0;\n\0\0");
  await repository.git(["add", "--all"]);

  expect(await fixFailure(repository.root)).toContain('Path: "a.ts"');
});

it("says that fix and scan need a Git repository", async () => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "zedbee-plain-")));
  vi.stubEnv("GIT_CEILING_DIRECTORIES", folder);
  const message = "Git could not open a repository here.";

  expect(await fixFailure(folder)).toContain(message);
  const terminal = io();
  await expect(
    executeScanCommand(
      {
        cwd: folder,
        format: "text",
        color: false,
        animations: false,
        service: false,
      },
      terminal,
    ),
  ).resolves.toBe(2);
  expect(terminal.stderr.join("")).toContain(message);
});
