import { describe, expect, it, vi } from "vitest";
import { fileURLToPath } from "node:url";
import { analyzePythonSnapshot } from "../../../../src/features/python/domain/engine.js";

describe("Python snapshot engine", () => {
  it("rejects unsafe paths without leaking source", async () => {
    await expect(
      analyzePythonSnapshot({
        executable: "/missing",
        files: [{ path: "../escape.py", text: "secret-example" }],
      }),
    ).rejects.toThrow("Python snapshot");
  });
  it("reports runner failures without source or process output", async () => {
    const promise = analyzePythonSnapshot({
      executable: "/missing",
      files: [
        {
          path: "app.py",
          text: "secret-example",
          policy: { checks: ["lint"] },
        },
      ],
    });
    await expect(promise).rejects.toThrow("Python analysis");
    await expect(promise).rejects.not.toThrow("secret-example");
  });
});

it.skipIf(!process.env.ZEDBEE_TEST_RUFF)(
  "analyzes a real snapshot and formats without changing input",
  async () => {
    const parserPath = fileURLToPath(
      new URL(
        "../../../../node_modules/@lezer/python/dist/index.js",
        import.meta.url,
      ),
    );
    const text = "def f(a):\n if a:\n  return missing\n";
    const result = await analyzePythonSnapshot({
      executable: process.env.ZEDBEE_TEST_RUFF!,
      parserPath,
      files: [
        {
          path: "src/a.py",
          text,
          policy: {
            checks: ["lint", "complexity", "readability", "formatting"],
          },
        },
      ],
    });
    expect(result.files[0]?.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ check: "lint", ruleId: "F821", line: 3 }),
        expect.objectContaining({
          check: "complexity",
          metric: 2,
          entity: expect.objectContaining({ endLine: 3 }),
        }),
        expect.objectContaining({ check: "readability", metric: 1 }),
      ]),
    );
    expect(result.files[0]?.formattedText).toContain("    if a:");
  },
);

it.skipIf(!process.env.ZEDBEE_TEST_RUFF)(
  "keeps syntax errors scoped to the affected file and redacts source",
  async () => {
    const parserPath = fileURLToPath(
      new URL(
        "../../../../node_modules/@lezer/python/dist/index.js",
        import.meta.url,
      ),
    );
    const result = await analyzePythonSnapshot({
      executable: process.env.ZEDBEE_TEST_RUFF!,
      parserPath,
      files: [
        {
          path: "bad.py",
          text: "def secret_example(:\n",
          policy: { checks: ["lint", "readability", "formatting"] },
        },
        {
          path: "good.py",
          text: "def good():\n    return 1\n",
          policy: { checks: ["readability"] },
        },
      ],
    });
    expect(result.files[0]?.incompleteChecks).toEqual([
      "readability",
      "formatting",
    ]);
    expect(result.files[0]?.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: "invalid-syntax",
          message: "Python syntax is invalid.",
        }),
      ]),
    );
    expect(result.files[1]?.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ check: "readability", metric: 0 }),
      ]),
    );
    expect(JSON.stringify(result)).not.toContain("secret_example");
  },
);

it("redacts malformed runner output", async () => {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(join(tmpdir(), "python-runner-test-"));
  try {
    const executable = join(dir, "runner");
    await writeFile(executable, '#!/bin/sh\nprintf "source-secret"\n', {
      mode: 0o700,
    });
    const promise = analyzePythonSnapshot({
      executable,
      files: [
        { path: "a.py", text: "source-secret", policy: { checks: ["lint"] } },
      ],
    });
    await expect(promise).rejects.toThrow(
      "Python analysis could not be completed.",
    );
    await expect(promise).rejects.not.toThrow("source-secret");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.skipIf(!process.env.ZEDBEE_TEST_RUFF)(
  "pairs Ruff scores with definitions even with an overlapping lambda",
  async () => {
    const parserPath = fileURLToPath(
      new URL(
        "../../../../node_modules/@lezer/python/dist/index.js",
        import.meta.url,
      ),
    );
    const result = await analyzePythonSnapshot({
      executable: process.env.ZEDBEE_TEST_RUFF!,
      parserPath,
      files: [
        {
          path: "a.py",
          text: "def f(a): return lambda x: x if a else 0\n",
          policy: { checks: ["complexity", "readability"] },
        },
      ],
    });
    const metrics = result.files[0]!.diagnostics;
    expect(metrics.filter((d) => d.check === "complexity")).toEqual([
      expect.objectContaining({
        metric: 1,
        entity: expect.objectContaining({ name: "f" }),
      }),
    ]);
    expect(metrics.filter((d) => d.check === "readability")).toHaveLength(2);
  },
);

it.skipIf(!process.env.ZEDBEE_TEST_RUFF)(
  "marks security incomplete for invalid syntax without suppressing sibling files",
  async () => {
    const result = await analyzePythonSnapshot({
      executable: process.env.ZEDBEE_TEST_RUFF!,
      files: [
        {
          path: "bad.py",
          text: "def private_value(:\n",
          policy: { checks: ["security"] },
        },
        {
          path: "good.py",
          text: 'eval("1")\n',
          policy: { checks: ["security"] },
        },
      ],
    });
    expect(result.files[0]?.incompleteChecks).toContain("security");
    expect(result.files[0]?.diagnostics).toEqual([]);
    expect(result.files[1]?.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ ruleId: "S307" })]),
    );
  },
);

it.skipIf(process.platform === "win32")(
  "waits for a cancelled runner to exit",
  async () => {
    const { mkdtemp, writeFile, readFile, rm } =
      await import("node:fs/promises");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(join(tmpdir(), "python-abort-test-"));
    try {
      const executable = join(dir, "runner");
      const pidFile = join(dir, "pid");
      await writeFile(
        executable,
        `#!/bin/sh\necho $$ > '${pidFile}'\nexec sleep 30\n`,
        { mode: 0o700 },
      );
      const controller = new AbortController();
      const promise = analyzePythonSnapshot({
        executable,
        files: [{ path: "a.py", text: "x=1", policy: { checks: ["lint"] } }],
        signal: controller.signal,
      });
      // The shell creates the file before it writes the process ID.
      const pid = await vi.waitFor(
        async () => {
          const text = await readFile(pidFile, "utf8");
          expect(text).toMatch(/^\d+\n$/u);
          return Number(text);
        },
        { timeout: 20_000, interval: 10 },
      );
      controller.abort();
      await expect(promise).rejects.toMatchObject({ name: "AbortError" });
      expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "splits long paths into command lines within the Windows limit",
  async () => {
    const { mkdtemp, writeFile, readFile, rm } =
      await import("node:fs/promises");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(join(tmpdir(), "python-batch-test-"));
    try {
      const executable = join(dir, "runner");
      const log = join(dir, "calls");
      await writeFile(
        executable,
        `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nprintf '[]'\n`,
        { mode: 0o700 },
      );
      const prefix = ["a".repeat(140), "b".repeat(140), "c".repeat(140)].join(
        "/",
      );
      const files = Array.from({ length: 100 }, (_, i) => ({
        path: `${prefix}/${i}.py`,
        text: "x=1",
        policy: { checks: ["lint"] as const },
      }));
      await analyzePythonSnapshot({ executable, files });
      const calls = (await readFile(log, "utf8")).trim().split("\n");
      expect(calls.length).toBeGreaterThan(1);
      expect(Math.max(...calls.map((call) => call.length))).toBeLessThan(28000);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
