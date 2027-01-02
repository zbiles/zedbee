import { describe, expect, it } from "vitest";
import { execa } from "execa";
import { chmod, realpath, symlink } from "node:fs/promises";
import { join } from "node:path";
import { managedAutomaticFixFor } from "../../../../../src/core/findings/attribution/fingerprint.js";
import { sanitizeCheckResult } from "../../../../../src/core/checks/results/sanitize-result.js";
import { renderJson } from "../../../../../src/features/scan/domain/report/formats/json.js";
import { renderSarif } from "../../../../../src/features/scan/domain/report/formats/sarif.js";
import { renderText } from "../../../../../src/features/scan/domain/report/formats/text.js";
import {
  createFinding,
  createReport,
} from "../../../../helpers/scan-report.js";
import { createGitRepository } from "../../../../helpers/git-repository.js";
import {
  resolveHookCommand,
  resolveInstalledCliCommand,
} from "../../../../../src/features/hooks/domain/command.js";
import { emptyStagedGuidance } from "../../../../../src/features/scan/domain/report/sections/source-identity.js";
import { fixCommandText } from "../../../../../src/features/scan/domain/report/fix-command.js";
import { executeScanCommand } from "../../../../../src/features/scan/cli/command.js";
import { createElement } from "react";
import { render } from "ink-testing-library";
import { ScanApp } from "../../../../../src/features/scan/ui/app.js";

function reportFor(prefix?: readonly string[]) {
  const finding = createFinding({
    check: "formatting",
    automaticFix: managedAutomaticFixFor("formatting")!,
  });
  return Object.assign(
    createReport({
      checks: [
        {
          checkId: "formatting",
          status: "completed",
          durationMs: 0,
          findings: [finding],
        },
      ],
      summary: {
        passed: 0,
        warnings: 0,
        failed: 1,
        incomplete: 0,
        findings: [finding],
      },
    }),
    prefix === undefined ? {} : { installedCliCommand: prefix },
  );
}

describe("installed CLI fix guidance", () => {
  it.each(["web", "web app's"])(
    "uses the installed %s CLI in public outputs without changing canonical findings",
    (project) => {
      const path = `./${project}/node_modules/zedbee/dist/cli.js`;
      const report = reportFor(["node", path]);
      const quoted = `'${path.replaceAll("'", "'\\''")}'`;
      const text = renderText(report, { width: 240, color: false });
      expect(text).toContain(`node ${quoted} fix formatting`);
      expect(text).not.toContain("npx --no-install zedbee fix formatting");
      const json = JSON.parse(renderJson(report));
      expect(json.checks[0].findings[0].automaticFix.command).toEqual([
        "node",
        path,
        "fix",
        "formatting",
      ]);
      const sarif = JSON.parse(renderSarif(report));
      expect(
        sarif.runs[0].results[0].properties["zedbee/automaticFixCommand"],
      ).toEqual(["node", path, "fix", "formatting"]);
      expect(
        sanitizeCheckResult(report.checks[0]!).findings[0]!.automaticFix,
      ).toEqual(managedAutomaticFixFor("formatting"));
    },
  );

  it("retains the canonical fallback when no local installation is available", () => {
    expect(renderText(reportFor(), { width: 240, color: false })).toContain(
      "npx --no-install zedbee fix formatting",
    );
  });

  it.each([false, true])(
    "uses the installed CLI in text and Ink with abbreviated=%s",
    (abbreviated) => {
      const report = reportFor([
        "node",
        "./web app's/node_modules/zedbee/dist/cli.js",
      ]);
      const presentation = {
        automatic: abbreviated,
        reportStatus: "available" as const,
        findings: report.summary.findings,
        totalFindingCount: 1,
        abbreviated,
        reportPath: "/private/tmp/zedbee-reports/hash/complete.json",
        maximumAge: "24h",
        warnings: [],
      };
      const expected =
        "node './web app'\\''s/node_modules/zedbee/dist/cli.js' fix formatting";
      expect(
        renderText(report, { width: 400, color: false, presentation }),
      ).toContain(expected);
      const app = render(
        createElement(ScanApp, {
          events: [],
          elapsedMs: 0,
          width: 400,
          color: false,
          animations: false,
          report,
          presentation,
        }),
      );
      expect(app.lastFrame()).toContain(expected);
      app.unmount();
    },
  );

  it.each([
    ["sh", "./web/node_modules/zedbee/dist/cli.js"],
    ["node", "./../cli.js"],
    ["node", "./web/\ncli.js"],
  ])("rejects unsafe output command prefixes %j", (...prefix) => {
    expect(
      renderText(reportFor(prefix), { width: 240, color: false }),
    ).toContain("npx --no-install zedbee fix formatting");
    expect(
      JSON.parse(renderJson(reportFor(prefix))).checks[0].findings[0]
        .automaticFix.command,
    ).toEqual(managedAutomaticFixFor("formatting")!.command);
  });

  it.each(["web", "web app's"])(
    "executes the same %s installation as the hook from a nested cwd",
    async (project) => {
      const repository = await createGitRepository();
      await repository.write(".gitignore", "node_modules/\n");
      await repository.write(
        `${project}/package.json`,
        JSON.stringify({ devDependencies: { zedbee: "*" } }),
      );
      await repository.write(
        `${project}/node_modules/zedbee/package.json`,
        JSON.stringify({ name: "zedbee", bin: { zedbee: "dist/cli.cjs" } }),
      );
      await repository.write(
        `${project}/node_modules/zedbee/dist/cli.cjs`,
        "require('node:fs').writeFileSync('invocation.json', JSON.stringify({cwd: process.cwd(), args: process.argv.slice(2)}));",
      );
      await repository.write(
        `${project}/node_modules/zedbee/dist/checkout/start.mjs`,
        "import {writeFileSync} from 'node:fs'; writeFileSync('invocation.json', JSON.stringify({cwd: process.cwd(), args: process.argv.slice(2)}));",
      );
      const prefix = await resolveInstalledCliCommand(repository.root);
      expect(prefix).toEqual([
        "node",
        `./${project}/node_modules/zedbee/dist/cli.cjs`,
      ]);
      const hook = await resolveHookCommand(repository.root);
      const fix = fixCommandText(managedAutomaticFixFor("formatting")!, prefix);
      const options = { cwd: join(repository.root, project), reject: false };
      expect((await execa("sh", ["-c", hook], options)).exitCode).toBe(0);
      const hooked = JSON.parse(await repository.read("invocation.json"));
      expect((await execa("sh", ["-c", fix], options)).exitCode).toBe(0);
      expect(JSON.parse(await repository.read("invocation.json"))).toEqual({
        cwd: hooked.cwd,
        args: ["fix", "formatting"],
      });
      expect(hooked.cwd).toBe(await realpath(repository.root));
    },
  );

  it.each(["web", "web app's"])(
    "runs rewrite guidance for %s from the repository root",
    async (project) => {
      const repository = await createGitRepository();
      const path = `./${project}/node_modules/zedbee/dist/cli.cjs`;
      await repository.write(
        `${project}/node_modules/zedbee/dist/cli.cjs`,
        "require('node:fs').writeFileSync('invocation.json', JSON.stringify(process.argv.slice(2)));",
      );
      const report = createReport({
        changedFileCount: 0,
        checks: [],
        installedCliCommand: ["node", path],
      });
      const guidance = emptyStagedGuidance(report);
      expect(guidance.join(" ")).toContain("repository root");
      const command = guidance.find((line) =>
        /^node .* --base HEAD~1$/u.test(line),
      )!;
      expect(
        (
          await execa("sh", ["-c", command], {
            cwd: repository.root,
            reject: false,
          })
        ).exitCode,
      ).toBe(0);
      expect(JSON.parse(await repository.read("invocation.json"))).toEqual([
        "scan",
        "--base",
        "HEAD~1",
      ]);
    },
  );

  it("runs the fallback with only a local install", async () => {
    const repository = await createGitRepository();
    await repository.write("package.json", '{"name":"fixture","private":true}');
    await repository.write(
      "node_modules/zedbee/package.json",
      '{"name":"zedbee","bin":{"zedbee":"cli.cjs"}}',
    );
    await repository.write(
      "node_modules/zedbee/cli.cjs",
      "#!/usr/bin/env node\nrequire('node:fs').writeFileSync('invocation.json', JSON.stringify(process.argv.slice(2)));",
    );
    await repository.write("node_modules/.bin/placeholder", "");
    await chmod(join(repository.root, "node_modules/zedbee/cli.cjs"), 0o755);
    await symlink(
      "../zedbee/cli.cjs",
      join(repository.root, "node_modules/.bin/zedbee"),
    );
    const command = emptyStagedGuidance(
      createReport({ changedFileCount: 0, checks: [] }),
    ).find((line) => /^npx .* --base HEAD~1$/u.test(line))!;
    const result = await execa("sh", ["-c", command], {
      cwd: repository.root,
      reject: false,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(await repository.read("invocation.json"))).toEqual([
      "scan",
      "--base",
      "HEAD~1",
    ]);
  });

  it("binds commands before rendering and preparing the complete report", async () => {
    const repository = await createGitRepository();
    await repository.write(".gitignore", "node_modules/\n");
    await repository.write(
      "web/package.json",
      '{"devDependencies":{"zedbee":"*"}}',
    );
    await repository.write(
      "web/node_modules/zedbee/package.json",
      '{"name":"zedbee","bin":"dist/cli.js"}',
    );
    await repository.write("web/node_modules/zedbee/dist/cli.js", "");
    const report = { ...reportFor(), repositoryRoot: repository.root };
    const output: string[] = [];
    let completeReportCommand: unknown;
    expect(
      await executeScanCommand(
        {
          cwd: repository.root,
          format: "json",
          color: false,
          animations: false,
        },
        {
          stdinIsTTY: false,
          stdoutIsTTY: false,
          width: 80,
          env: {},
          writeStdout: (value) => output.push(value),
          writeStderr() {},
        },
        {
          async resolveRepositoryRoot() {
            return repository.root;
          },
          async scan() {
            return report;
          },
          async openInk() {
            throw new Error("unused");
          },
          async preparePresentation(prepared) {
            completeReportCommand = JSON.parse(renderJson(prepared)).checks[0]
              .findings[0].automaticFix.command;
            return {
              automatic: false,
              reportStatus: "not-requested",
              findings: prepared.summary.findings,
              totalFindingCount: 1,
              abbreviated: false,
              warnings: [],
            };
          },
        },
      ),
    ).toBe(0);
    const expected = [
      "node",
      "./web/node_modules/zedbee/dist/cli.js",
      "fix",
      "formatting",
    ];
    expect(completeReportCommand).toEqual(expected);
    expect(
      JSON.parse(output.join("")).checks[0].findings[0].automaticFix.command,
    ).toEqual(expected);
    expect(report.checks[0]!.findings[0]!.automaticFix!.command[0]).toBe("npx");
  });
});
