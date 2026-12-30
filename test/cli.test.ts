import { describe, expect, it, vi } from "vitest";
import { main, runCli, scanTimeoutOverrides } from "../src/cli.js";
import { ZEDBEE_VERSION } from "../src/shared/package-version.js";
import { resolveScanResourcePolicy } from "../src/git/resource-policy.js";

it.each(["--version", "-V"])(
  "prints the running package version for %s",
  async (flag) => {
    const stdout = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    try {
      expect(await main(["node", "zedbee", flag])).toBe(0);
      expect(stdout).toHaveBeenCalledExactlyOnceWith(`${ZEDBEE_VERSION}\n`);
      expect(stderr).not.toHaveBeenCalled();
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  },
);

it("also skips a pull when the merge hook delegates to the generated pre-commit command", async () => {
  vi.stubEnv("GIT_REFLOG_ACTION", "pull");
  vi.stubEnv(`GITHEAD_${"a".repeat(40)}`, "incoming");
  const stderr = vi
    .spyOn(process.stderr, "write")
    .mockImplementation(() => true);
  try {
    const executeScanCommand = vi.fn(async () => 1 as const);
    const startTelemetry = vi.fn();
    const result = await runCli(
      ["node", "zedbee", "scan", "--hook-invocation"],
      { executeScanCommand, startTelemetry },
    );
    expect(result).toBe(0);
    expect(executeScanCommand).not.toHaveBeenCalled();
    expect(startTelemetry).not.toHaveBeenCalled();
    expect(stderr).toHaveBeenCalledWith(
      "Swarm skipped the automatic pull merge.\n",
    );
  } finally {
    stderr.mockRestore();
    vi.unstubAllEnvs();
  }
});

it.each([
  { flags: ["--merge"], action: "pull origin develop", oid: "c".repeat(40) },
  {
    flags: ["--hook-invocation", "--merge"],
    action: "merge incoming",
    oid: "c".repeat(40),
  },
  {
    flags: ["--hook-invocation"],
    action: "pull origin develop",
    oid: "invalid",
  },
  {
    flags: ["--hook-invocation", "--base", "main"],
    action: "pull origin develop",
    oid: "c".repeat(40),
  },
  {
    flags: ["--hook-invocation", "--format", "json"],
    action: "pull origin develop",
    oid: "c".repeat(40),
  },
])(
  "runs an explicitly requested comparison or a hook without automatic pull evidence: $flags $action $oid",
  async ({ flags, action, oid }) => {
    vi.stubEnv("GIT_REFLOG_ACTION", action);
    vi.stubEnv(`GITHEAD_${oid}`, "incoming");
    try {
      const executeScanCommand = vi.fn(async () => 0 as const);
      expect(
        await runCli(["node", "zedbee", "scan", ...flags], {
          executeScanCommand,
        }),
      ).toBe(0);
      expect(executeScanCommand).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

describe("scanTimeoutOverrides", () => {
  it.each(["scan", "fix"] as const)(
    "accepts --no-service for %s without changing output options",
    async (command) => {
      let service: boolean | undefined;
      const result = await runCli(
        ["node", "zedbee", command, "--no-service", "--format", "json"],
        {
          executeScanCommand: async (options) => {
            service = options.service;
            return 0;
          },
          executeFixCommand: async (options) => {
            service = options.service;
            return 0;
          },
        },
      );
      expect(result).toBe(0);
      expect(service).toBe(false);
    },
  );
  it.each([
    ["--timeout", "30s", "--no-timeout"],
    ["--no-timeout", "--timeout", "30s"],
  ])(
    "makes --no-timeout dominant when both flags are supplied: %s %s %s",
    (...flags) => {
      const overrides = scanTimeoutOverrides(
        ["node", "zedbee", "scan", ...flags],
        "30s",
      );

      expect(overrides).toEqual({ noTimeout: true });
      expect(
        resolveScanResourcePolicy({ gitHardTimeout: "60s" }, overrides)
          .gitHardTimeoutMs,
      ).toBeUndefined();
    },
  );

  it("keeps --timeout as the hard-timeout override when no-timeout is absent", () => {
    expect(
      scanTimeoutOverrides(
        ["node", "zedbee", "scan", "--timeout", "30s"],
        "30s",
      ),
    ).toEqual({ timeout: "30s" });
  });
});

describe("init workflow options", () => {
  it.each(["github", "none"] as const)(
    "forwards --workflow %s to setup",
    async (workflow) => {
      let actual: string | undefined;
      const code = await runCli(
        [
          "node",
          "zedbee",
          "init",
          "--hook",
          "none",
          "--workflow",
          workflow,
          "--yes",
        ],
        {
          executeInitCommand: async (options) => {
            actual = options.workflow;
            return 0;
          },
        },
      );
      expect(code).toBe(0);
      expect(actual).toBe(workflow);
    },
  );
});

it("forwards the experimental ESLint choice and separate permissions to setup", async () => {
  let actual: unknown;
  const code = await runCli(
    [
      "node",
      "zedbee",
      "init",
      "--eslint-engine",
      "project",
      "--trust-project-eslint",
      "--allow-project-eslint-messages",
      "--yes",
    ],
    {
      executeInitCommand: async (options) => {
        actual = options;
        return 0;
      },
    },
  );
  expect(code).toBe(0);
  expect(actual).toMatchObject({
    eslintEngine: "project",
    trustProjectEslint: true,
    allowProjectEslintMessages: true,
  });
});

it.each(["contextual", "source-free"] as const)(
  "forwards --diagnostic-messages %s independently of source excerpts",
  async (diagnosticMessages) => {
    let actual: unknown;
    const code = await runCli(
      [
        "node",
        "zedbee",
        "scan",
        "--diagnostic-messages",
        diagnosticMessages,
        "--no-source",
        "--format",
        "json",
      ],
      {
        executeScanCommand: async (options) => {
          actual = options;
          return 0;
        },
      },
    );
    expect(code).toBe(0);
    expect(actual).toMatchObject({
      diagnosticMessages,
      sourceExcerpts: "exclude",
    });
  },
);

it("offers source-free managed messages during init", async () => {
  let actual: unknown;
  const code = await runCli(
    ["node", "zedbee", "init", "--diagnostic-messages", "source-free", "--yes"],
    {
      executeInitCommand: async (options) => {
        actual = options;
        return 0;
      },
    },
  );
  expect(code).toBe(0);
  expect(actual).toMatchObject({ diagnosticMessages: "source-free" });
});

it("supports explicit uncached CLI scans without changing default cache policy", async () => {
  const values: (boolean | undefined)[] = [];
  for (const flags of [[], ["--no-cache"]]) {
    expect(
      await runCli(["node", "zedbee", "scan", "--format", "json", ...flags], {
        executeScanCommand: async (options) => {
          values.push(options.cache);
          return 0;
        },
      }),
    ).toBe(0);
  }
  expect(values).toEqual([undefined, false]);
});

it("runs the compiled executable for version and scan help", async () => {
  const { execa } = await import("execa");
  const version = await execa(process.execPath, ["dist/cli.js", "--version"], {
    reject: false,
  });
  expect(version.exitCode).toBe(0);
  expect(version.stdout).toMatch(/^\d+\.\d+\.\d+/u);
  const scan = await execa(
    process.execPath,
    ["dist/cli.js", "scan", "--help"],
    { reject: false },
  );
  expect(scan.exitCode).toBe(0);
  expect(scan.stdout).toContain("scan");
});

it("passes --working-tree through without collecting telemetry", async () => {
  let workingTree: boolean | undefined;
  let collected = false;
  const code = await runCli(
    ["node", "zedbee", "scan", "--working-tree", "--format", "json"],
    {
      startTelemetry: () => {
        collected = true;
        throw new Error("unexpected telemetry");
      },
      executeScanCommand: async (options) => {
        workingTree = options.workingTree;
        return 0;
      },
    },
  );
  expect(code).toBe(0);
  expect(workingTree).toBe(true);
  expect(collected).toBe(false);
});

it.each([["--base", "HEAD"], ["--merge"], ["--hook-invocation"]])(
  "refuses --working-tree with %s",
  async (...flags) => {
    let scanned = false;
    await expect(
      runCli(["node", "zedbee", "scan", "--working-tree", ...flags], {
        executeScanCommand: async () => {
          scanned = true;
          return 0;
        },
      }),
    ).rejects.toMatchObject({ code: "commander.conflictingOption" });
    expect(scanned).toBe(false);
  },
);
