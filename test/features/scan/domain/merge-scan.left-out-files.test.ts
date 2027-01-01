import { expect, it } from "vitest";
import { fixture, scan } from "./merge-scan-fixture.js";

it("reports a clash between branches when a branch also changed a left-out file", async () => {
  const repo = await fixture();
  await repo.git(["switch", "incoming"]);
  await repo.write("generated/api.ts", "export const api = 1;\n");
  await repo.write(
    "incoming-caller.ts",
    "import { advisoryLabel } from './summarize';\nexport const text: string = advisoryLabel();\n",
  );
  await repo.commitAll("incoming");
  await repo.git(["switch", "main"]);
  await repo.write("summarize.ts", "export const advisoryLabel = () => 1;\n");
  await repo.commitAll("main");
  await repo.git(["merge", "--no-commit", "--no-ff", "incoming"]);

  const report = await scan(repo.root);

  expect(report.summary.findings.map(({ location }) => location?.file)).toEqual(
    ["incoming-caller.ts"],
  );
  expect(
    report.checks
      .filter(({ checkId }) => checkId === "types")
      .map(({ status }) => status),
  ).toEqual(["completed", "skipped"]);
});
