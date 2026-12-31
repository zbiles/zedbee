import { expect, it } from "vitest";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { scan } from "./merge-scan-fixture.js";

/** Both branches change `value.js`; `merged` is staged as the resolution. */
async function scanResolution(versions: {
  readonly base: string;
  readonly main: string;
  readonly incoming: string;
  readonly merged: string;
}) {
  const repo = await createGitRepository("zedbee-merge-shared-");
  await repo.write("package.json", '{ "name": "merge", "private": true }\n');
  await repo.write(
    ".zedbeerc.jsonc",
    '{ "schemaVersion": 2, "profile": "fast" }\n',
  );
  await repo.write("value.js", versions.base);
  await repo.commitAll("base");
  await repo.git(["switch", "-c", "incoming"]);
  await repo.write("value.js", versions.incoming);
  await repo.commitAll("incoming");
  await repo.git(["switch", "main"]);
  await repo.write("value.js", versions.main);
  await repo.commitAll("main");
  await repo.git(["merge", "--no-commit", "--no-ff", "incoming"]);
  await repo.write("value.js", versions.merged);
  await repo.git(["add", "value.js"]);
  const report = await scan(repo.root);
  expect(report.mergeParents).toHaveLength(2);
  return {
    exitCode: report.exitCode,
    findings: report.checks
      .flatMap((check) => check.findings)
      .map(({ rule, location }) => [
        rule,
        location?.startLine,
        location?.endLine,
      ]),
  };
}

function branches(first: number, last: number): string {
  const returns = (count: number, offset: number) =>
    Array.from(
      { length: count },
      (_, index) => `  if (x === ${offset + index}) return ${index};\n`,
    ).join("");
  return `export function pick(x) {\n${returns(first, 0)}  x += 1;\n  x += 2;\n  x += 3;\n${returns(last, 200)}  return 0;\n}\n`;
}

it("blocks a function that both branches made more complex by different amounts", async () => {
  const { exitCode, findings } = await scanResolution({
    base: branches(5, 5),
    main: branches(9, 5),
    incoming: branches(5, 12),
    merged: branches(12, 12),
  });
  expect(exitCode).toBe(1);
  expect(findings.map(([rule]) => rule)).toContain("cyclomatic-complexity");
});

const calls = (...lines: readonly string[]) =>
  `export function run(log, on) {\n${lines.map((line) => `  ${line}\n`).join("")}}\n`;

it("reports only the badly formatted lines that are new to both parents", async () => {
  expect(
    await scanResolution({
      base: calls('log("start");', 'log("end");'),
      main: calls('log("start");', 'log("main");', 'log("end");'),
      incoming: calls('log("start");', 'log("side");', 'log("end");'),
      merged: calls(
        'log("start");',
        "if (on) {",
        'log("main");',
        'log("side");',
        'log( "fresh" )',
        "}",
        'log("end");',
      ),
    }),
  ).toEqual({ exitCode: 1, findings: [["prettier", 6, 6]] });
});

it("passes bad formatting that each came from one parent", async () => {
  expect(
    await scanResolution({
      base: calls('log("start");', 'log("end");'),
      main: calls('log( "main" );', 'log("start");', 'log("end");'),
      incoming: calls('log("start");', 'log("end");', 'log( "side" );'),
      merged: calls(
        'log( "main" );',
        'log("start");',
        'log("end");',
        'log( "side" );',
      ),
    }),
  ).toEqual({ exitCode: 0, findings: [] });
});
