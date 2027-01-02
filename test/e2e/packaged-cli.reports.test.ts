import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  temporaryReportRoot,
  preparePackagedCli,
  removePackagedCli,
  createInstalledRepository,
  runZedbee,
  runPackagedCli,
  temporaryJsonReports,
} from "./packaged-cli-fixture.js";

beforeAll(preparePackagedCli);

afterAll(removePackagedCli);

async function runAutomaticScan(repositoryRoot: string) {
  return runPackagedCli(repositoryRoot, [
    "scan",
    "--no-color",
    "--no-animations",
  ]);
}

/** A slow machine legitimately reports waiting time; nothing else may appear. */
function withoutWaitingNotices(stderr: string): string {
  return stderr.replace(
    /^Swarm is still scanning \(\d+s\)[^\n]*(?:\n|$)/gmu,
    "",
  );
}

describe("packaged Zedbee CLI", () => {
  it("bounds automatic piped findings and persists the complete JSON report", async () => {
    const repository = await createInstalledRepository();
    for (let index = 1; index <= 26; index += 1) {
      await repository.write(
        `src/value-${index}.ts`,
        `export const value${index}={answer:${index}}\n`,
      );
    }
    await repository.git(["add", "--", "src"]);

    const result = await runAutomaticScan(repository.root);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("Showing 25 of 26 findings.");
    const reportSection = result.stdout.match(
      /COMPLETE REPORT\n([^\n]+)(?:\n|$)/u,
    );
    expect(reportSection, result.stdout).not.toBeNull();
    expect(result.stdout.match(/COMPLETE REPORT/gu)).toHaveLength(1);
    const reportPath = reportSection?.[1] ?? "";
    expect(reportPath).toBeTruthy();
    expect(relative(temporaryReportRoot, reportPath)).not.toMatch(
      /^\.\.(?:[/\\]|$)/u,
    );
    const report = JSON.parse(await readFile(reportPath, "utf8")) as {
      readonly checks: readonly { readonly findings: readonly unknown[] }[];
    };
    expect(report.checks.flatMap((check) => check.findings)).toHaveLength(26);
    expect(withoutWaitingNotices(result.stderr)).toBe("");
  });

  it("persists a successful zero-finding automatic report with blank guidance", async () => {
    const repository = await createInstalledRepository();
    await repository.write("value.ts", "export const value = 1;\n");
    await repository.git(["add", "--", "value.ts"]);

    const result = await runAutomaticScan(repository.root);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("COMMIT ALLOWED");
    expect(result.stdout).not.toContain("AGENT GUIDANCE");
    expect(result.stdout).not.toContain("AGENT NEXT STEP");
    expect(result.stdout.match(/COMPLETE REPORT/gu)).toHaveLength(1);
    const reportSection = result.stdout.match(
      /COMPLETE REPORT\n([^\n]+)(?:\n|$)/u,
    );
    expect(reportSection, result.stdout).not.toBeNull();
    const reportPath = reportSection?.[1] ?? "";
    const report = JSON.parse(await readFile(reportPath, "utf8")) as {
      readonly checks: readonly { readonly findings: readonly unknown[] }[];
    };
    expect(report.checks.flatMap((check) => check.findings)).toEqual([]);
    expect(withoutWaitingNotices(result.stderr)).toBe("");
  });

  // Keep independent CLI invocations separate so failures identify the command.
  it("lists SARIF in the packaged scan help", async () => {
    const repository = await createInstalledRepository();
    const help = await runPackagedCli(repository.root, ["scan", "--help"]);

    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain("sarif");
  });

  it.each(["sarif", "text"] as const)(
    "accepts explicit %s output from the packaged scan without writing a report",
    async (format) => {
      const repository = await createInstalledRepository();
      await repository.write("value.ts", "export const value = 1;\n");
      await repository.git(["add", "--", "value.ts"]);

      const reportsBefore = await temporaryJsonReports();
      const result = await runZedbee(repository.root, format);
      const reportsAfter = await temporaryJsonReports();

      expect(result.exitCode).toBe(0);
      if (format === "sarif") {
        expect(JSON.parse(result.stdout).version).toBe("2.1.0");
      } else {
        expect(result.stdout).toContain("BEE-UTIFUL");
      }
      expect(withoutWaitingNotices(result.stderr)).toBe("");
      expect(reportsAfter).toEqual(reportsBefore);
    },
  );

  it("exports every blocked fixture finding as a complete SARIF report", async () => {
    const repository = await createInstalledRepository();
    await repository.write("value.ts", "export const value={answer:42}\n");
    await repository.git(["add", "--", "value.ts"]);

    const result = await runZedbee(repository.root, "sarif");
    const report = JSON.parse(result.stdout) as {
      readonly version: string;
      readonly runs: readonly [
        {
          readonly results: readonly {
            readonly ruleId: string;
            readonly properties: { readonly checkId: string };
          }[];
          readonly invocations: readonly [
            {
              readonly executionSuccessful: boolean;
              readonly toolExecutionNotifications: readonly unknown[];
              readonly properties: {
                readonly outcome: string;
                readonly exitCode: number;
              };
            },
          ];
        },
      ];
    };

    expect(result.exitCode).toBe(1);
    expect(report.version).toBe("2.1.0");
    expect(report.runs[0].results).toHaveLength(1);
    expect(report.runs[0].results[0]).toMatchObject({
      ruleId: "formatting/prettier",
      properties: { checkId: "formatting" },
    });
    expect(report.runs[0].invocations[0]).toMatchObject({
      executionSuccessful: true,
      toolExecutionNotifications: [],
      properties: { outcome: "blocked", exitCode: 1 },
    });
  });

  it("reports incomplete packaged scans in SARIF notifications", async () => {
    const repository = await createInstalledRepository();
    await repository.write("value.ts", "export const value = 1;\n");
    await repository.git(["add", "--", "value.ts"]);
    await repository.write(".zedbeerc.jsonc", '{"schemaVersion":');
    await repository.git(["add", "--", ".zedbeerc.jsonc"]);

    const result = await runZedbee(repository.root, "sarif");
    const report = JSON.parse(result.stdout) as {
      readonly version: string;
      readonly runs: readonly [
        {
          readonly results: readonly unknown[];
          readonly invocations: readonly [
            {
              readonly executionSuccessful: boolean;
              readonly toolExecutionNotifications: readonly {
                readonly descriptor: { readonly id: string };
              }[];
              readonly properties: {
                readonly outcome: string;
                readonly exitCode: number;
              };
            },
          ];
        },
      ];
    };

    expect(result.exitCode).toBe(2);
    expect(report.version).toBe("2.1.0");
    expect(report.runs[0].results).toEqual([]);
    expect(report.runs[0].invocations[0]).toMatchObject({
      executionSuccessful: false,
      properties: { outcome: "incomplete", exitCode: 2 },
    });
    expect(
      report.runs[0].invocations[0].toolExecutionNotifications,
    ).toHaveLength(1);
    expect(
      report.runs[0].invocations[0].toolExecutionNotifications[0]?.descriptor
        .id,
    ).toBe("CONFIG_INVALID");
  });
});
