import { expect, it } from "vitest";
import { inspectHookState } from "../../../../src/features/hooks/domain/hook-state.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

it.each(['{"name":', "[]", '{"simple-git-hooks":"npx zedbee scan"}'])(
  "still says whether a hook is installed when package.json is %s",
  async (manifest) => {
    const repository = await createGitRepository();
    await repository.write("package.json", manifest);

    expect(await inspectHookState(repository.root, false)).toMatchObject({
      status: "warning",
      message: "No active Zedbee pre-commit hook is installed.",
    });
  },
);
