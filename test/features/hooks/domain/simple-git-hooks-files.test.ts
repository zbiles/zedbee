import { realpath } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { detectHookIntegration } from "../../../../src/features/hooks/domain/detect.js";
import { inspectHookState } from "../../../../src/features/hooks/domain/hook-state.js";
import { renderInitFailure } from "../../../../src/features/init/domain/presentation.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const MANIFEST = '{"devDependencies":{"simple-git-hooks":"2.14.0"}}';

describe("simple-git-hooks with a configuration file of its own", () => {
  it.each([
    [".simple-git-hooks.json", '{"pre-commit":"npm test"}'],
    ["simple-git-hooks.mjs", 'export default { "pre-commit": "npm test" };'],
  ])("shows what to add to %s", async (path, contents) => {
    const repo = await createGitRepository();
    await repo.write("package.json", MANIFEST);
    await repo.write(path, contents);
    const error = await detectHookIntegration(repo.root, "auto").catch(
      (reason: unknown) => reason,
    );
    const message = renderInitFailure(error);
    expect(message).toContain(path);
    expect(message).toContain("zedbee scan --hook-invocation --merge");
  });

  it("leaves package.json alone once the file runs the scan", async () => {
    const repo = await createGitRepository();
    await repo.write("package.json", MANIFEST);
    await repo.write(
      "simple-git-hooks.json",
      JSON.stringify({
        "pre-commit": "npx --no-install zedbee scan --hook-invocation",
      }),
    );
    const integration = await detectHookIntegration(repo.root, "auto");
    expect(integration).toMatchObject({
      hook: "simple-git-hooks",
      activation: { status: "pending" },
    });
    expect(integration.change).toBeUndefined();
    expect(
      (await inspectHookState(await realpath(repo.root), false)).message,
    ).toContain("configured but is not active");
  });
});
