import { expect, it } from "vitest";
import { detectHookIntegration } from "../../../../src/features/hooks/domain/detect.js";
import { installedHookCommand } from "../../../../src/features/hooks/domain/installed-command.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

async function sharedSetup(cliPath: string) {
  const repo = await createGitRepository();
  await repo.write("package.json", '{"name":"root"}');
  const { activation } = await detectHookIntegration(
    repo.root,
    "tracked",
    installedHookCommand(cliPath),
  );
  return activation;
}

it("says a root install activates hooks for teammates", async () => {
  const { remediation } = await sharedSetup(
    "./node_modules/zedbee/dist/cli.js",
  );
  expect(remediation).toContain(
    "Teammates activate hooks during normal dependency installation.",
  );
});

it("gives teammates the command to run when Swarm is in a subfolder", async () => {
  const activation = await sharedSetup(
    "./my app/node_modules/zedbee/dist/cli.js",
  );
  const command =
    "node './my app/node_modules/zedbee/dist/cli.js' hooks install";
  expect(activation.remediation).toContain(command);
  expect(activation.remediation).not.toContain("normal dependency");
  expect(activation.stagingDetails?.teammates).toContain(command);
});
