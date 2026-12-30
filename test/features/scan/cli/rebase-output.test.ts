import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { executeScanCommand } from "../../../../src/features/scan/cli/command.js";
import type { ScanCommandOptions } from "../../../../src/features/scan/cli/run.js";
import { createFinding, createReport } from "../../../helpers/scan-report.js";

describe("automatic rebase hook output", () => {
  it("keeps clean rebase output short, while preserving findings and explicit formats", async () => {
    const root = await mkdtemp(join(tmpdir(), "swarm-rebase-"));
    try {
      execFileSync("git", ["init", "-q", root]);
      await mkdir(join(root, ".git", "rebase-merge"));
      const run = async (
        overrides: Partial<ScanCommandOptions>,
        blocked = false,
      ) => {
        let out = "";
        let ink = 0;
        let prepared = 0;
        const report = blocked
          ? createReport({
              outcome: "blocked",
              exitCode: 1,
              summary: {
                passed: 0,
                warnings: 0,
                failed: 1,
                incomplete: 0,
                findings: [createFinding()],
              },
            })
          : createReport();
        const code = await executeScanCommand(
          {
            cwd: root,
            format: "auto",
            color: false,
            animations: false,
            hookInvocation: true,
            ...overrides,
          },
          {
            stdinIsTTY: true,
            stdoutIsTTY: true,
            width: 80,
            env: {},
            writeStdout: (s) => (out += s),
            writeStderr: (s) => (out += s),
          },
          {
            resolveRepositoryRoot: async () => root,
            scan: async () => report,
            openInk: async () => {
              ink++;
              return {
                update() {},
                async finish() {
                  out += "full report";
                },
                async close() {},
              };
            },
            preparePresentation: async () => {
              prepared++;
              return {
                automatic: false,
                reportStatus: "not-requested",
                findings: report.summary.findings,
                totalFindingCount: report.summary.findings.length,
                abbreviated: false,
                warnings: [],
              };
            },
          },
        );
        return { out, ink, prepared, code };
      };
      const clean = await run({});
      expect(clean.code).toBe(0);
      expect(clean.out).toMatch(/Swarm.*pass/i);
      expect(clean.ink).toBe(0);
      expect(clean.prepared).toBe(1);
      const blocked = await run({}, true);
      expect(blocked.code).toBe(1);
      expect(blocked.out).toContain("Staged code does not match");
      const explicit = await run({ format: "ink" });
      expect(explicit.out).toContain("full report");
      const manual = await run({ hookInvocation: false });
      expect(manual.out).toContain("full report");
      const diagnostic = await run({ debug: true });
      expect(diagnostic.out).toContain("full report");
      await rm(join(root, ".git", "rebase-merge"), { recursive: true });
      await writeFile(join(root, ".git", "rebase-merge"), "not a directory");
      expect((await run({})).out).toContain("full report");
      await rm(join(root, ".git", "rebase-merge"));
      await mkdir(join(root, ".git", "rebase-apply"));
      await writeFile(join(root, ".git", "rebase-apply", "applying"), "");
      expect((await run({})).out).toContain("full report");
      await rm(join(root, ".git", "rebase-apply", "applying"));
      await writeFile(join(root, ".git", "rebase-apply", "rebasing"), "");
      expect((await run({})).out).toMatch(/Swarm.*pass/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
