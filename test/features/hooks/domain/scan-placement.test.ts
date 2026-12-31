import { spawnSync } from "node:child_process";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { installedHookCommand } from "../../../../src/features/hooks/domain/installed-command.js";
import { updateHuskyHook } from "../../../../src/features/hooks/domain/managers/husky.js";
import { exitBeforeScan } from "../../../../src/features/hooks/domain/managers/scan-placement.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const command = installedHookCommand("./node_modules/zedbee/dist/cli.js");

/** Runs the updated hook with a stand-in scan that prints SCAN. */
async function runHook(hook: string, scanExit = 0, shell = ["sh"]) {
  const { root } = await createGitRepository();
  const folder = join(root, "node_modules/zedbee/dist/checkout");
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, "start.mjs"),
    `if (process.argv.includes("scan")) { console.log("SCAN"); process.exit(${scanExit}); }`,
  );
  const path = join(root, "hook");
  await writeFile(path, updateHuskyHook(hook, command));
  await chmod(path, 0o755);
  const [program, ...options] = shell;
  const result = spawnSync(program!, [...options, path], {
    cwd: root,
    encoding: "utf8",
  });
  return { status: result.status, output: result.stdout };
}

describe("a scan added to an existing hook", () => {
  it.each([
    ["the last command fails", "sh -c 'exit 3'\n"],
    ["the last command fails before exit $?", "sh -c 'exit 3'\nexit $?\n"],
    ["the last command fails before a bare exit", "sh -c 'exit 3'\nexit\n"],
    ["a comment follows the failure", "sh -c 'exit 3'\n# done\n"],
  ])("still blocks when %s", async (_name, body) => {
    const { status } = await runHook(`#!/bin/sh\n${body}`);
    expect(status).toBe(3);
  });

  it("still blocks under Husky when the first half of && fails", async () => {
    const hook = "sh -c 'exit 3' && echo tests\n";
    expect((await runHook(hook, 0, ["sh", "-e"])).status).toBe(3);
  });

  it.each([
    ["exec", "exec echo lint\n"],
    [
      "exec in every branch",
      "if true; then\n  exec echo lint\nelse\n  exit 1\nfi\n",
    ],
    ["exit in one branch", "echo lint\nif true; then\n  exit 0\nfi\n"],
    ["exit in braces", "{ echo lint; exit 0; }\n"],
    ["exit in a loop", "for f in a; do\n  echo lint\n  exit\ndone\n"],
    ["exit with a comment after it", "echo lint\nexit 0\n# end\n"],
    ["exit with a semicolon", "echo lint\nexit 0;\n"],
  ])("runs when the hook ends in %s", async (_name, body) => {
    const passing = await runHook(`#!/bin/sh\n${body}`);
    expect(passing.output).toContain("SCAN");
    expect(passing.output).toContain("lint");
    expect(passing.status).toBe(0);
    expect((await runHook(`#!/bin/sh\n${body}`, 1)).status).toBe(1);
  });

  it("keeps ignoring failures the project chose to ignore", async () => {
    const { status, output } = await runHook("#!/bin/sh\nfalse\nexit 0\n");
    expect({ status, output }).toEqual({ status: 0, output: "SCAN\n" });
  });

  it("runs after commands when exec only redirects output", async () => {
    const { output } = await runHook("#!/bin/sh\nexec 2>&1\necho lint\n");
    expect(output).toBe("lint\nSCAN\n");
  });

  it.each(["npm test\n", "exec npm test\n", "npm test\nexit $?\n"])(
    "changes nothing the second time for %j",
    (body) => {
      const once = updateHuskyHook(`#!/bin/sh\n${body}`, command);
      expect(updateHuskyHook(once, command)).toBe(once);
    },
  );

  it.each([
    ['[ -n "$CI" ] && exit 0\nnpm test\n', 3],
    ["main() {\n  exit\n}\nmain\n", 4],
  ])("finds where %j can skip the scan", (body, line) => {
    const hook = updateHuskyHook(`#!/bin/sh\n${body}`, command);
    expect(exitBeforeScan(hook)).toBe(line);
  });

  it.each([
    "npm test || exit\n",
    "npm test || exit 1\n",
    "# exit 0\nnpm test\n",
    "echo exit 0\n",
    "npm test\nexit 0\n",
  ])("does not warn about %j", (body) => {
    const hook = updateHuskyHook(`#!/bin/sh\n${body}`, command);
    expect(exitBeforeScan(hook)).toBeUndefined();
  });

  it("repairs a hook an earlier release set up", () => {
    const earlier = `#!/bin/sh\nnpm test\n${command} || exit $?\n`;
    expect(updateHuskyHook(earlier, command)).toBe(
      updateHuskyHook("#!/bin/sh\nnpm test\n", command),
    );
  });
});
