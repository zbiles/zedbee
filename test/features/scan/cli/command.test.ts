import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runCli } from "../../../../src/cli.js";
import { executeScanCommand } from "../../../../src/features/scan/cli/command.js";
import { normalizeTerminalWidth } from "../../../../src/shared/text/terminal-width.js";
import { selectOutputFormat } from "../../../../src/shared/command/output-format.js";
import { INTERRUPT_EXIT_CODES } from "../../../../src/shared/command/output-format.js";
import { createReport } from "../../../helpers/scan-report.js";
import { io, dependencies, reportWithFindings } from "./command-fixture.js";

describe("selectOutputFormat", () => {
  it.each([
    ["redirected stdout", false, 120, {}],
    ["narrow terminal", true, 79, {}],
    ["CI true", true, 120, { CI: "true" }],
    ["CI one", true, 120, { CI: "1" }],
    ["CI provider value", true, 120, { CI: "buildkite" }],
    ["dumb terminal", true, 120, { TERM: "dumb" }],
    ["screen-reader terminal", true, 120, { INK_SCREEN_READER: "true" }],
  ] as const)(
    "selects text for automatic output in a %s",
    (_name, stdoutIsTTY, width, env) => {
      expect(selectOutputFormat("auto", { stdoutIsTTY, width, env })).toBe(
        "text",
      );
    },
  );

  it("selects Ink for automatic output in a wide ordinary TTY", () => {
    expect(
      selectOutputFormat("auto", { stdoutIsTTY: true, width: 120, env: {} }),
    ).toBe("ink");
    expect(
      selectOutputFormat("auto", { stdoutIsTTY: true, width: 120, env: {} }),
    ).toBe("ink");
  });

  it("treats invalid terminal widths and false CI values as unknown", () => {
    for (const width of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        selectOutputFormat("auto", {
          stdoutIsTTY: true,
          width,
          env: { CI: "false" },
        }),
      ).toBe("ink");
    }
  });

  it.each(["ink", "text", "json", "sarif"] as const)(
    "never downgrades explicit %s output",
    (format) => {
      expect(
        selectOutputFormat(format, {
          stdoutIsTTY: false,
          width: 20,
          env: {
            CI: "true",
            TERM: "dumb",
            INK_SCREEN_READER: "true",
          },
        }),
      ).toBe(format);
    },
  );
});

describe("normalizeTerminalWidth", () => {
  it("accepts positive finite integers and uses the ordinary width otherwise", () => {
    expect(normalizeTerminalWidth(79)).toBe(79);
    for (const value of [undefined, 0, -1, 79.5, Number.NaN, Infinity]) {
      expect(normalizeTerminalWidth(value)).toBe(80);
    }
  });
});

describe("executeScanCommand", () => {
  it("passes the requested base unchanged into the scan", async () => {
    const terminal = io(false);
    let receivedBase: string | undefined;
    const deps = dependencies();
    deps.scan = async (options) => {
      receivedBase = options.baseRef;
      return createReport();
    };

    const exitCode = await executeScanCommand(
      {
        cwd: "/repo",
        format: "text",
        color: false,
        animations: false,
        baseRef: " origin/main ",
      },
      terminal,
      deps,
    );

    expect(exitCode).toBe(0);
    expect(receivedBase).toBe(" origin/main ");
  });

  it.each(["json", "sarif"] as const)(
    "emits no partial %s document when presentation serialization fails",
    async (format) => {
      const terminal = io(false);
      const deps = dependencies();
      deps.scan = async () => reportWithFindings(26);
      deps.preparePresentation = async () => {
        throw new TypeError("unsafe display text");
      };

      const exitCode = await executeScanCommand(
        { cwd: "/repo", format, color: false, animations: false },
        terminal,
        deps,
      );

      expect(exitCode).toBe(2);
      expect(terminal.stdout).toEqual([]);
      expect(terminal.stderr).toEqual([
        "Zedbee could not complete the scan.\n",
      ]);
    },
  );

  it("mounts Ink for auto format in a TTY and passes accessibility options", async () => {
    const terminal = io(true);
    const renders: unknown[] = [];
    const deps = dependencies(async (report, options) => {
      renders.push({ report, options });
    });

    const exitCode = await executeScanCommand(
      {
        cwd: "/repo",
        format: "auto",
        color: false,
        animations: false,
      },
      terminal,
      deps,
    );

    expect(exitCode).toBe(0);
    expect(renders).toHaveLength(1);
    expect(renders[0]).toMatchObject({
      options: {
        requestedFormat: "auto",
        color: false,
        animations: false,
        width: 80,
      },
    });
    expect(terminal.stdout).toEqual([]);
  });

  it("uses deterministic text when auto output is piped", async () => {
    const terminal = io(false);
    let received: unknown;
    const deps = dependencies();
    deps.scan = async (options) => {
      received = options;
      return createReport();
    };

    const exitCode = await executeScanCommand(
      {
        cwd: "/repo",
        format: "auto",
        color: true,
        animations: true,
        source: "omit",
        messages: "source-free",
      },
      terminal,
      deps,
    );

    expect(exitCode).toBe(0);
    expect(received).toMatchObject({
      reportingSurface: "text",
      sourceExcerpts: "exclude",
      diagnosticMessages: "source-free",
    });
    expect(terminal.stdout.join("")).toContain("BEE-UTIFUL");
    expect(terminal.stdout.join("")).not.toMatch(/\u001B\[[0-9;]*m/);
  });

  it("never mounts Ink for JSON and preserves the report exit code", async () => {
    const terminal = io(true);
    let mounted = false;
    const deps = dependencies(async () => {
      mounted = true;
    });
    let received: unknown;
    deps.scan = async (options) => {
      received = options;
      return createReport({ outcome: "blocked", exitCode: 1 });
    };

    const exitCode = await executeScanCommand(
      {
        cwd: "/repo",
        format: "json",
        color: true,
        animations: true,
        source: "include",
      },
      terminal,
      deps,
    );

    expect(exitCode).toBe(1);
    expect(mounted).toBe(false);
    expect(received).toMatchObject({
      reportingSurface: "json",
      sourceExcerpts: "include",
    });
    expect(JSON.parse(terminal.stdout.join(""))).toMatchObject({ exitCode: 1 });
  });

  it("renders SARIF without Ink and preserves the report exit code", async () => {
    const terminal = io(true);
    let mounted = false;
    const deps = dependencies(async () => {
      mounted = true;
    });
    let received: unknown;
    const report = createReport({ outcome: "blocked", exitCode: 1 });
    deps.scan = async (options) => {
      received = options;
      return report;
    };

    const exitCode = await executeScanCommand(
      {
        cwd: "/repo",
        format: "sarif",
        color: true,
        animations: true,
        source: "include",
      },
      terminal,
      deps,
    );

    expect(exitCode).toBe(report.exitCode);
    expect(mounted).toBe(false);
    expect(received).toMatchObject({
      reportingSurface: "sarif",
      sourceExcerpts: "include",
    });
    const stdout = terminal.stdout.join("");
    expect(JSON.parse(stdout).version).toBe("2.1.0");
    expect(stdout).toMatch(/\n$/u);
    expect(stdout).not.toMatch(/\n\n$/u);
    expect(stdout).not.toMatch(/\u001B\[[0-9;]*m/u);
    expect(terminal.stderr).toEqual([]);
  });

  it("keeps stdout empty when SARIF rendering fails", async () => {
    const terminal = io(false);
    const deps = dependencies();
    deps.scan = async () =>
      createReport({
        checks: [
          {
            checkId: "formatting",
            status: "invalid",
            durationMs: 4,
            findings: [],
          },
        ] as unknown as ReturnType<typeof createReport>["checks"],
      });

    const exitCode = await executeScanCommand(
      { cwd: "/repo", format: "sarif", color: false, animations: false },
      terminal,
      deps,
    );

    expect(exitCode).toBe(2);
    expect(terminal.stdout).toEqual([]);
    expect(terminal.stderr).toEqual(["Zedbee could not complete the scan.\n"]);
  });

  it("treats NO_COLOR as authoritative", async () => {
    const terminal = io(true);
    terminal.env.NO_COLOR = "1";
    const renders: unknown[] = [];

    await executeScanCommand(
      { cwd: "/repo", format: "ink", color: true, animations: true },
      terminal,
      dependencies(async (_report, options) => {
        renders.push(options);
      }),
    );

    expect(renders).toEqual([
      {
        requestedFormat: "ink",
        color: false,
        animations: true,
        width: 80,
      },
    ]);
  });

  it("rejects configuration paths outside the repository", async () => {
    const terminal = io(false);
    let scanned = false;
    const deps = dependencies();
    deps.scan = async () => {
      scanned = true;
      return createReport();
    };

    const exitCode = await executeScanCommand(
      {
        cwd: "/repo",
        format: "text",
        color: false,
        animations: false,
        configPath: "../outside.jsonc",
      },
      terminal,
      deps,
    );

    expect(exitCode).toBe(2);
    expect(scanned).toBe(false);
    expect(terminal.stderr).toEqual([
      "Zedbee configuration must be a .jsonc file inside the repository.\n",
    ]);
  });

  it("passes a validated repository configuration path into the scan", async () => {
    const terminal = io(false);
    let receivedPath: string | undefined;
    const deps = dependencies();
    deps.scan = async (options) => {
      receivedPath = options.configPath;
      return createReport();
    };

    const exitCode = await executeScanCommand(
      {
        cwd: "/repo",
        format: "text",
        color: false,
        animations: false,
        configPath: "config/zedbee.jsonc",
      },
      terminal,
      deps,
    );

    expect(exitCode).toBe(0);
    expect(receivedPath).toBe(resolve("/repo", "config/zedbee.jsonc"));
  });

  it("passes the command cancellation signal into the scan", async () => {
    const terminal = io(false);
    const controller = new AbortController();
    let receivedSignal: AbortSignal | undefined;
    const deps = dependencies();
    deps.scan = async (options) => {
      receivedSignal = options.signal;
      return createReport();
    };

    await executeScanCommand(
      {
        cwd: "/repo",
        format: "text",
        color: false,
        animations: false,
        signal: controller.signal,
      },
      terminal,
      deps,
    );

    expect(receivedSignal).toBe(controller.signal);
  });
});

describe("runCli", () => {
  it.each(["scan", "fix"] as const)(
    "passes %s --debug to the controller",
    async (command) => {
      let received: unknown;
      const stderr = vi
        .spyOn(process.stderr, "write")
        .mockImplementation(() => true);
      try {
        const exit = await runCli(
          ["node", "zedbee", command, "--debug", "--format", "json"],
          {
            executeScanCommand: async (options) => {
              received = options;
              return 1;
            },
            executeFixCommand: async (options) => {
              received = options;
              return 1;
            },
          },
        );
        expect(exit).toBe(1);
        expect(received).toMatchObject({ debug: true, format: "json" });
      } finally {
        stderr.mockRestore();
      }
    },
  );
  it("describes index/base targets and selected-target source excerpts", async () => {
    const stdout: string[] = [];
    const write = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((value) => {
        stdout.push(String(value));
        return true;
      });
    try {
      await expect(
        runCli(["node", "zedbee", "scan", "--help"]),
      ).rejects.toMatchObject({ code: "commander.helpDisplayed" });
    } finally {
      write.mockRestore();
    }
    const help = stdout.join("");

    expect(help).toContain(
      "scan staged changes, the working tree, or a committed target",
    );
    expect(help).toContain("source excerpts in the report");
    expect(help).not.toContain("scan the exact staged Git snapshot");
  });

  it("passes scan --base to the scan command unchanged", async () => {
    let received: unknown;

    const exitCode = await runCli(
      ["node", "zedbee", "scan", "--base", " origin/main ", "--format", "text"],
      {
        executeScanCommand: async (options) => {
          received = options;
          return 0;
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(received).toMatchObject({ baseRef: " origin/main " });
  });

  it.each(["fix", "checks", "doctor", "init"])(
    "rejects --base on %s as an unknown option",
    async (command) => {
      const stderr = vi
        .spyOn(process.stderr, "write")
        .mockImplementation(() => true);
      try {
        await expect(
          runCli(["node", "zedbee", command, "--base", "origin/main"], {
            executeScanCommand: async () => 0,
          }),
        ).rejects.toMatchObject({ code: "commander.unknownOption" });
      } finally {
        stderr.mockRestore();
      }
    },
  );
});

describe("INTERRUPT_EXIT_CODES", () => {
  it("uses conventional interrupted process statuses", () => {
    expect(INTERRUPT_EXIT_CODES.SIGHUP).toBe(129);
    expect(INTERRUPT_EXIT_CODES.SIGINT).toBe(130);
    expect(INTERRUPT_EXIT_CODES.SIGTERM).toBe(143);
  });
});
