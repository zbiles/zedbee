import { describe, expect, it, vi } from "vitest";
import { executeScanCommand } from "../../../../src/features/scan/cli/command.js";
import { createReport } from "../../../helpers/scan-report.js";
import {
  io,
  dependencies,
  reportWithFindings,
  completePresentation,
} from "./command-fixture.js";

describe("executeScanCommand", () => {
  it.each(["auto", "text", "json", "sarif", "ink"] as const)(
    "enables the cold reference only for automatic human output (%s)",
    async (format) => {
      const terminal = io(false);
      const deps = dependencies();
      deps.scan = async (options) => {
        expect(options.showColdScanReference).toBe(
          format === "auto" ? true : undefined,
        );
        if (options.showColdScanReference)
          options.onEvent?.({
            type: "scan-cold-reference",
            workload: "simple",
            checkId: "zedbee",
            target: ".",
            timestamp: 0,
          });
        return createReport();
      };
      await executeScanCommand(
        { cwd: "/repo", format, color: false, animations: false, cache: false },
        terminal,
        deps,
      );
      expect(terminal.stderr.join("")).toContain(
        format === "auto" ? "simple TypeScript examples" : "",
      );
      if (format !== "auto")
        expect(terminal.stderr.join("")).not.toContain(
          "simple TypeScript examples",
        );
    },
  );

  it.each(["auto", "json", "sarif"] as const)(
    "only reports a previous similar scan to human output (%s)",
    async (format) => {
      const terminal = io(false);
      const deps = dependencies();
      const read = vi.fn(async () => 12_345);
      const write = vi.fn(async () => {});
      deps.readScanTiming = read;
      deps.writeScanTiming = write;
      deps.scan = async ({ onTimingScope }) => {
        await onTimingScope?.("a".repeat(64), "24h");
        if (format === "auto")
          expect(terminal.stderr.join("")).toMatch(/similar.*12/i);
        else expect(terminal.stderr).toEqual([]);
        return createReport();
      };
      await executeScanCommand(
        { cwd: "/repo", format, color: false, animations: false },
        terminal,
        deps,
      );
      expect(read).toHaveBeenCalledTimes(format === "auto" ? 1 : 0);
      expect(write).toHaveBeenCalledTimes(format === "auto" ? 1 : 0);
    },
  );

  it("does not access timing history when caching is disabled", async () => {
    const terminal = io(false);
    const deps = dependencies();
    deps.readScanTiming = vi.fn(async () => 10_000);
    deps.writeScanTiming = vi.fn(async () => {});
    deps.scan = async ({ onTimingScope }) => {
      expect(onTimingScope).toBeUndefined();
      return createReport();
    };
    await executeScanCommand(
      {
        cwd: "/repo",
        format: "auto",
        color: false,
        animations: false,
        cache: false,
      },
      terminal,
      deps,
    );
    expect(deps.readScanTiming).not.toHaveBeenCalled();
    expect(deps.writeScanTiming).not.toHaveBeenCalled();
  });

  it("sends timing history to the live dashboard without writing stderr", async () => {
    const terminal = io(true);
    terminal.width = 120;
    const deps = dependencies();
    const update = vi.fn();
    deps.openInk = async () => ({
      update,
      async finish() {},
      async close() {},
    });
    deps.readScanTiming = async () => 12_000;
    deps.writeScanTiming = async () => {};
    deps.scan = async ({ onTimingScope }) => {
      await onTimingScope?.("a".repeat(64), "24h");
      return createReport();
    };
    await executeScanCommand(
      { cwd: "/repo", format: "auto", color: false, animations: false },
      terminal,
      deps,
    );
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "scan-timing-history",
        durationMs: 12_000,
      }),
    );
    expect(terminal.stderr).toEqual([]);
  });

  it.each(["auto", "text", "json", "sarif", "ink"] as const)(
    "limits periodic progress to linear human output (%s)",
    async (format) => {
      vi.useFakeTimers();
      try {
        const terminal = io(false);
        const deps = dependencies();
        deps.scan = async ({ onEvent }) => {
          const event = { checkId: "types", target: "web", timestamp: 0 };
          onEvent?.({ ...event, type: "check-running" });
          await vi.advanceTimersByTimeAsync(2_999);
          expect(terminal.stderr).toEqual([]);
          await vi.advanceTimersByTimeAsync(1);
          if (format === "auto" || format === "text")
            expect(terminal.stderr).toEqual([
              expect.stringMatching(/still scanning.*TypeScript \(web\)/u),
            ]);
          else expect(terminal.stderr).toEqual([]);
          const lines = terminal.stderr.length;
          await vi.advanceTimersByTimeAsync(30_000);
          expect(terminal.stderr).toHaveLength(lines * 2);
          return createReport();
        };
        expect(
          await executeScanCommand(
            { cwd: "/repo", format, color: false, animations: false },
            terminal,
            deps,
          ),
        ).toBe(0);
        const output = terminal.stderr.slice();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(terminal.stderr).toEqual(output);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("shows the current merge parent and clears stale check activity on failure", async () => {
    vi.useFakeTimers();
    try {
      const terminal = io(false);
      const deps = dependencies();
      deps.scan = async ({ onEvent }) => {
        const scan = { checkId: "zedbee", target: ".", timestamp: 0 };
        const check = { checkId: "types", target: "web", timestamp: 1 };
        onEvent?.({ ...scan, type: "merge-parent", parent: 1, total: 2 });
        onEvent?.({ ...check, type: "check-running" });
        await vi.advanceTimersByTimeAsync(30_000);
        onEvent?.({ ...check, type: "parent-check-settled", status: "PASS" });
        await vi.advanceTimersByTimeAsync(30_000);
        onEvent?.({ ...scan, type: "merge-parent", parent: 2, total: 2 });
        onEvent?.({ ...scan, type: "scan-phase", phase: "cleanup" });
        await vi.advanceTimersByTimeAsync(30_000);
        throw new Error("simulated failure");
      };
      expect(
        await executeScanCommand(
          { cwd: "/repo", format: "text", color: false, animations: false },
          terminal,
          deps,
        ),
      ).toBe(2);
      expect(terminal.stderr).toEqual([
        expect.stringContaining("parent 1 of 2 · TypeScript (web)"),
        expect.stringContaining("parent 1 of 2 · 1 pass"),
        expect.stringContaining("parent 2 of 2 · Cleaning up scan resources"),
        "Zedbee could not complete the scan.\n",
      ]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(terminal.stderr).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["json", "sarif"] as const)(
    "writes %s maintenance warnings to stderr without changing the scan result",
    async (format) => {
      const terminal = io(false);
      const report = reportWithFindings(1);
      const deps = dependencies();
      deps.scan = async () => report;
      deps.preparePresentation = async (preparedReport) => ({
        ...completePresentation(preparedReport),
        warnings: [
          {
            code: "TEMP_REPORT_CLEANUP_FAILED",
            message: "An expired report remains.",
            path: "/tmp/zedbee-reports/hash/stuck.json",
          },
        ],
      });

      const exitCode = await executeScanCommand(
        { cwd: "/repo", format, color: false, animations: false },
        terminal,
        deps,
      );

      expect(exitCode).toBe(1);
      expect(terminal.stderr.join("")).toContain("REPORT MAINTENANCE WARNING");
      expect(terminal.stderr.join("")).toContain(
        "/tmp/zedbee-reports/hash/stuck.json",
      );
      expect(() => JSON.parse(terminal.stdout.join(""))).not.toThrow();
    },
  );

  it.each(["text", "json", "sarif"] as const)(
    "keeps scan preparation events out of %s output",
    async (format) => {
      const report = createReport();
      const deps = dependencies();
      deps.scan = async () => report;
      const original = io(false);
      await executeScanCommand(
        { cwd: "/repo", format, color: false, animations: false },
        original,
        deps,
      );
      deps.scan = async (options) => {
        options.onEvent?.({
          type: "scan-phase",
          checkId: "zedbee",
          target: ".",
          timestamp: 1,
          phase: "snapshot-construction",
        });
        return report;
      };
      const updated = io(false);
      await executeScanCommand(
        { cwd: "/repo", format, color: false, animations: false },
        updated,
        deps,
      );
      expect(updated.stdout).toEqual(original.stdout);
      expect(updated.stderr).toEqual(original.stderr);
    },
  );

  it.each(["text", "json", "sarif"] as const)(
    "writes a Git soft-timeout warning to stderr for %s without contaminating stdout",
    async (format) => {
      const terminal = io(false);
      const deps = dependencies();
      deps.scan = async (options) => {
        options.onEvent?.({
          type: "git-soft-timeout",
          checkId: "zedbee",
          target: ".",
          timestamp: 1,
        });
        return createReport();
      };

      const exitCode = await executeScanCommand(
        { cwd: "/repo", format, color: false, animations: false },
        terminal,
        deps,
      );

      expect(exitCode).toBe(0);
      expect(terminal.stderr.join("")).toContain("GIT IS SLOW");
      if (format !== "text") {
        expect(() => JSON.parse(terminal.stdout.join(""))).not.toThrow();
      }
    },
  );

  it("lets the controller own the scan while the Ink session observes live events", async () => {
    const terminal = io(true);
    const deps = dependencies();
    let receivedOptions: unknown;
    const observed: unknown[] = [];
    let renderOptions: unknown;
    deps.openInk = async (options) => {
      renderOptions = options;
      return {
        update: (event) => {
          observed.push(event);
        },
        async finish() {},
        async close() {},
      };
    };
    deps.scan = async (scanOptions) => {
      receivedOptions = { scanOptions, renderOptions };
      scanOptions.onEvent?.({
        type: "check-running",
        checkId: "lint",
        target: ".",
        timestamp: 1,
      });
      return createReport();
    };

    const exitCode = await executeScanCommand(
      { cwd: "/repo", format: "auto", color: true, animations: false },
      terminal,
      deps,
    );

    expect(exitCode).toBe(0);
    expect(observed).toHaveLength(1);
    expect(receivedOptions).toMatchObject({
      scanOptions: { repositoryRoot: "/repo", reportingSurface: "ink" },
      renderOptions: {
        requestedFormat: "auto",
        color: true,
        animations: false,
        width: 80,
      },
    });
  });
});
