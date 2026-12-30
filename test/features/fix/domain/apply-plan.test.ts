import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AnalyzerExecutor } from "../../../../src/features/check-engine/data/runner/executor-types.js";
import * as analyzerRunner from "../../../../src/features/check-engine/data/runner/run-job.js";
import {
  AnalyzerJobError,
  analyzerDiagnostic,
} from "../../../../src/core/checks/results/diagnostics.js";
import { applyFixPlan } from "../../../../src/features/fix/domain/apply-plan.js";
import { DEFAULT_FORMATTING_SETTINGS } from "../../../../src/core/configuration/checks/formatting.js";
import type { PreparedFixPlan } from "../../../../src/features/fix/contract/types.js";
import { writeWorkingFile } from "../../../../src/features/fix/data/write-working-file.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { createInspectionFixture } from "../../../core/project/fixture.js";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-engine/data/runner/executor.js";
import { AnalysisSessionCleanupError } from "../../../../src/features/check-engine/data/runner/cleanup-failure.js";
import { digest, prepared } from "./apply-plan-fixture.js";

describe("applyFixPlan", () => {
  it("fails closed when a caller-owned formatting session cannot prove cleanup", async () => {
    const fixture = await createInspectionFixture();
    const source = "const x=1";
    await fixture.write("a.js", source);
    const local = createLocalAnalyzerExecutor();
    const executor: AnalyzerExecutor = {
      async openSession(options) {
        const session = await local.openSession(options);
        return {
          run: session.run.bind(session),
          async close() {
            throw new Error("private close failure");
          },
        };
      },
      close: () => local.close(),
    };
    try {
      await expect(
        applyFixPlan(
          prepared(fixture.root, "a.js", source, [
            {
              kind: "format-file",
              checkId: "formatting",
              file: "a.js",
              findingIds: ["format"],
              severities: ["error"],
              settings: DEFAULT_FORMATTING_SETTINGS,
            },
          ]),
          { executor },
        ),
      ).rejects.toBeInstanceOf(AnalysisSessionCleanupError);
      const next = await local.openSession();
      await next.close();
    } finally {
      await local.close();
    }
  });

  it("retains safe formatting job diagnostics in a fix issue", async () => {
    const fixture = await createInspectionFixture();
    const source = "const x=1";
    await fixture.write("a.js", source);
    const diagnostic = analyzerDiagnostic({
      checkId: "formatting",
      operation: "format-working-source",
      category: "abnormal-exit",
      exitCode: 7,
    });
    const plan = prepared(fixture.root, "a.js", source, [
      {
        kind: "format-file",
        checkId: "formatting",
        file: "a.js",
        findingIds: ["format"],
        severities: ["error"],
        settings: DEFAULT_FORMATTING_SETTINGS,
      },
    ]);
    const result = await applyFixPlan(plan, {
      async formatWorkingSource() {
        throw new AnalyzerJobError(diagnostic);
      },
    });
    expect(result.issues[0]).toMatchObject({ kind: "format", diagnostic });
  });

  it("formats during apply through a real analyzer job", async () => {
    const fixture = await createInspectionFixture();
    const source = "const x=1";
    await fixture.write("a.js", source);
    const job = vi.spyOn(analyzerRunner, "runAnalyzerJob");
    try {
      const plan = prepared(fixture.root, "a.js", source, [
        {
          kind: "format-file",
          checkId: "formatting",
          file: "a.js",
          findingIds: ["format"],
          severities: ["error"],
          settings: DEFAULT_FORMATTING_SETTINGS,
        },
      ]);
      const result = await applyFixPlan(plan);
      expect(result.changedFiles).toEqual(["a.js"]);
      expect(await readFile(join(fixture.root, "a.js"), "utf8")).toBe(
        "const x = 1;\n",
      );
      expect(job).toHaveBeenCalledWith(
        expect.objectContaining({
          checkId: "formatting",
          operation: "format-working-source",
          input: expect.objectContaining({ source }),
        }),
        {},
      );
    } finally {
      job.mockRestore();
    }
  });

  it("propagates formatting cancellation and never writes the cancelled file", async () => {
    const fixture = await createInspectionFixture();
    const source = "const x=1";
    await fixture.write("a.js", source);
    const controller = new AbortController();
    const plan = prepared(fixture.root, "a.js", source, [
      {
        kind: "format-file",
        checkId: "formatting",
        file: "a.js",
        findingIds: ["format"],
        severities: ["error"],
        settings: DEFAULT_FORMATTING_SETTINGS,
      },
    ]);
    let wrote = false;
    await expect(
      applyFixPlan(plan, {
        signal: controller.signal,
        async formatWorkingSource(_input, options) {
          expect(options?.signal).toBe(controller.signal);
          controller.abort();
          throw new Error("cancelled");
        },
        async writeWorkingFile() {
          wrote = true;
        },
      }),
    ).rejects.toThrow();
    expect(wrote).toBe(false);
    expect(await readFile(join(fixture.root, "a.js"), "utf8")).toBe(source);
  });

  it.skipIf(process.platform === "win32")(
    "retains committed progress when cancellation arrives during directory sync",
    async () => {
      const fixture = await createInspectionFixture();
      const source = "const x=1";
      await fixture.write("a.js", source);
      const controller = new AbortController();
      const plan = prepared(fixture.root, "a.js", source, [
        {
          kind: "format-file",
          checkId: "formatting",
          file: "a.js",
          findingIds: ["format"],
          severities: ["error"],
          settings: DEFAULT_FORMATTING_SETTINGS,
        },
      ]);
      const rejected = await applyFixPlan(plan, {
        signal: controller.signal,
        formatWorkingSource: async () => "const x = 1;\n",
        writeWorkingFile: (request) =>
          writeWorkingFile({
            ...request,
            dependencies: { syncDirectory: async () => controller.abort() },
          }),
      }).catch((error: unknown) => error);
      expect(rejected).toMatchObject({
        result: { changedFiles: ["a.js"], appliedFixes: 1 },
      });
      expect(await readFile(join(fixture.root, "a.js"), "utf8")).toBe(
        "const x = 1;\n",
      );
      expect(
        (await readdir(fixture.root)).filter((file) =>
          file.startsWith(".zedbee-"),
        ),
      ).toEqual([]);
    },
  );

  it("stops after the first of two files without losing committed progress", async () => {
    const fixture = await createGitRepository();
    const source = "const x=1";
    const files = ["a.js", "b.js"];
    for (const file of files) await fixture.write(file, source);
    await fixture.git(["add", "--all"]);
    const index = await readFile(join(fixture.root, ".git/index"));
    const parts = files.map((file) =>
      prepared(fixture.root, file, source, [
        {
          kind: "format-file",
          checkId: "formatting",
          file,
          findingIds: ["format"],
          severities: ["error"],
          settings: DEFAULT_FORMATTING_SETTINGS,
        },
      ]),
    );
    const plan: PreparedFixPlan = {
      ...parts[0]!,
      candidates: parts.flatMap((part) => part.candidates),
      workingFiles: new Map(parts.flatMap((part) => [...part.workingFiles])),
    };
    const controller = new AbortController();
    const failure = await applyFixPlan(plan, {
      signal: controller.signal,
      formatWorkingSource: async () => "const x = 1;\n",
      writeWorkingFile: async (request) => {
        await writeWorkingFile(request);
        controller.abort();
      },
    }).catch((error: unknown) => error);
    expect(failure).toMatchObject({
      result: { changedFiles: ["a.js"], appliedFixes: 1, exitCode: 1 },
    });
    expect(await readFile(join(fixture.root, "a.js"), "utf8")).toBe(
      "const x = 1;\n",
    );
    expect(await readFile(join(fixture.root, "b.js"), "utf8")).toBe(source);
    expect(await readFile(join(fixture.root, ".git/index"))).toEqual(index);
    expect(
      (await readdir(fixture.root)).filter((file) =>
        file.startsWith(".zedbee-"),
      ),
    ).toEqual([]);
  });

  it("refuses a stale raw-byte observation at apply without changing the file", async () => {
    const fixture = await createInspectionFixture();
    const original = "// \ufffd\nconst x=1";
    const intervening = Buffer.concat([
      Buffer.from("// "),
      Buffer.from([0xff]),
      Buffer.from("\nconst x=1"),
    ]);
    await fixture.write("a.js", original);
    const plan = prepared(fixture.root, "a.js", original, [
      {
        kind: "format-file",
        checkId: "formatting",
        file: "a.js",
        findingIds: ["format"],
        severities: ["error"],
        settings: DEFAULT_FORMATTING_SETTINGS,
      },
    ]);
    await writeFile(join(fixture.root, "a.js"), intervening);
    const outcome = await applyFixPlan(plan);
    expect(outcome).toMatchObject({
      changedFiles: [],
      issues: [{ kind: "stale" }],
    });
    expect(await readFile(join(fixture.root, "a.js"))).toEqual(intervening);
  });

  it("round-trips valid UTF-8 and a BOM when applying working-file formatting", async () => {
    const fixture = await createInspectionFixture();
    const source = "\ufeff// 漢字😀\ufffd\nconst x=1";
    await fixture.write("a.js", source);
    const plan = prepared(fixture.root, "a.js", source, [
      {
        kind: "format-file",
        checkId: "formatting",
        file: "a.js",
        findingIds: ["format"],
        severities: ["error"],
        settings: DEFAULT_FORMATTING_SETTINGS,
      },
    ]);
    const outcome = await applyFixPlan(plan);
    expect(outcome).toMatchObject({ changedFiles: ["a.js"], issues: [] });
    expect(await readFile(join(fixture.root, "a.js"))).toEqual(
      Buffer.from("\ufeff// 漢字😀\ufffd\nconst x = 1;\n"),
    );
  });

  it("formats the complete current working file only when formatting was selected", async () => {
    const fixture = await createInspectionFixture();
    const source = "const value=1;;\nconst unstaged={value:2}\n";
    await fixture.write("src/value.ts", source);
    const exact = {
      kind: "exact-file" as const,
      checkId: "lint" as const,
      file: "src/value.ts",
      baseSource: source,
      edits: [
        {
          findingId: "one",
          severity: "error" as const,
          start: 14,
          end: 15,
          replacement: "",
        },
      ],
    };
    const formatted = await applyFixPlan(
      prepared(fixture.root, "src/value.ts", source, [
        exact,
        {
          kind: "format-file",
          checkId: "formatting",
          file: "src/value.ts",
          findingIds: ["format"],
          severities: ["error"],
          settings: DEFAULT_FORMATTING_SETTINGS,
        },
      ]),
    );
    expect(await readFile(join(fixture.root, "src/value.ts"), "utf8")).toBe(
      "const value = 1;\nconst unstaged = { value: 2 };\n",
    );
    expect(formatted.appliedFixes).toBe(2);

    const lintOnly = "const value=1;;\nconst unstaged={value:2}\n";
    await fixture.write("src/lint-only.ts", lintOnly);
    await applyFixPlan(
      prepared(fixture.root, "src/lint-only.ts", lintOnly, [
        { ...exact, file: "src/lint-only.ts", baseSource: lintOnly },
      ]),
    );
    expect(await readFile(join(fixture.root, "src/lint-only.ts"), "utf8")).toBe(
      "const value=1;\nconst unstaged={value:2}\n",
    );
  });

  it("reports stale and write failures independently while applying safe files", async () => {
    const fixture = await createInspectionFixture();
    await mkdir(join(fixture.root, "src"), { recursive: true });
    const source = "const value = 1;;\n";
    await writeFile(join(fixture.root, "src", "good.ts"), source);
    await writeFile(
      join(fixture.root, "src", "stale.ts"),
      "changed after preview\n",
    );
    const candidate = (file: string) => ({
      kind: "exact-file" as const,
      checkId: "lint" as const,
      file,
      baseSource: source,
      edits: [
        {
          findingId: file,
          severity: "error" as const,
          start: 16,
          end: 17,
          replacement: "",
        },
      ],
    });
    const plan = prepared(fixture.root, "src/good.ts", source, [
      candidate("src/good.ts"),
      candidate("src/stale.ts"),
    ]);
    const result = await applyFixPlan({
      ...plan,
      workingFiles: new Map([
        ...plan.workingFiles,
        [
          "src/stale.ts",
          {
            path: "src/stale.ts",
            content: source,
            sha256: digest(source),
            mode: 0o644,
            hasUnstagedChanges: false,
          },
        ],
      ]),
    });
    expect(await readFile(join(fixture.root, "src", "good.ts"), "utf8")).toBe(
      "const value = 1;\n",
    );
    expect(result.issues).toEqual([
      expect.objectContaining({ kind: "stale", file: "src/stale.ts" }),
    ]);
  });

  it("returns an unchanged file when formatting produces the same complete source", async () => {
    const fixture = await createInspectionFixture();
    const source = "const value = 1;\n";
    await fixture.write("src/value.ts", source);
    const result = await applyFixPlan(
      prepared(fixture.root, "src/value.ts", source, [
        {
          kind: "format-file",
          checkId: "formatting",
          file: "src/value.ts",
          findingIds: ["format"],
          severities: ["error"],
          settings: DEFAULT_FORMATTING_SETTINGS,
        },
      ]),
    );
    expect(result).toMatchObject({
      exitCode: 0,
      changedFiles: [],
      unchangedFiles: ["src/value.ts"],
      appliedFixes: 0,
    });
  });

  it.skipIf(process.platform === "win32")(
    "reports a committed durability failure without asking callers to retry",
    async () => {
      const fixture = await createInspectionFixture();
      const source = "const value = 1;;\n";
      await fixture.write("src/value.ts", source);
      const result = await applyFixPlan(
        prepared(fixture.root, "src/value.ts", source, [
          {
            kind: "exact-file",
            checkId: "lint",
            file: "src/value.ts",
            baseSource: source,
            edits: [
              {
                findingId: "extra",
                severity: "error",
                start: 16,
                end: 17,
                replacement: "",
              },
            ],
          },
        ]),
        {
          writeWorkingFile: (request) =>
            writeWorkingFile({
              ...request,
              dependencies: {
                syncDirectory: async () => {
                  throw new Error("directory sync failed");
                },
              },
            }),
        },
      );
      expect(await readFile(join(fixture.root, "src/value.ts"), "utf8")).toBe(
        "const value = 1;\n",
      );
      expect(result).toMatchObject({
        exitCode: 1,
        appliedFixes: 1,
        changedFiles: ["src/value.ts"],
        issues: [
          expect.objectContaining({
            kind: "write",
            message: expect.stringContaining("was replaced"),
            remediation: expect.stringContaining("Do not retry"),
          }),
        ],
      });
    },
  );

  it("continues after an actual write failure while preserving another file's progress", async () => {
    const fixture = await createInspectionFixture();
    const source = "const value = 1;;\n";
    await fixture.write("src/good.ts", source);
    await fixture.write("src/bad.ts", source);
    const candidate = (file: string) => ({
      kind: "exact-file" as const,
      checkId: "lint" as const,
      file,
      baseSource: source,
      edits: [
        {
          findingId: file,
          severity: "error" as const,
          start: 16,
          end: 17,
          replacement: "",
        },
      ],
    });
    const plan = prepared(fixture.root, "src/good.ts", source, [
      candidate("src/good.ts"),
      candidate("src/bad.ts"),
    ]);
    const result = await applyFixPlan(
      {
        ...plan,
        workingFiles: new Map([
          ...plan.workingFiles,
          [
            "src/bad.ts",
            {
              path: "src/bad.ts",
              content: source,
              sha256: digest(source),
              mode: 0o644,
              hasUnstagedChanges: false,
            },
          ],
        ]),
      },
      {
        writeWorkingFile: async (request) => {
          if (request.file === "src/bad.ts") {
            await writeWorkingFile({
              ...request,
              dependencies: {
                write: async (handle, contents) => {
                  await handle.writeFile(contents.slice(0, 2), "utf8");
                  throw new Error("injected partial write failure");
                },
              },
            });
            return;
          }
          await writeWorkingFile(request);
        },
      },
    );
    expect(await readFile(join(fixture.root, "src/good.ts"), "utf8")).toBe(
      "const value = 1;\n",
    );
    expect(await readFile(join(fixture.root, "src/bad.ts"), "utf8")).toBe(
      source,
    );
    expect(result).toMatchObject({
      exitCode: 1,
      appliedFixes: 1,
      changedFiles: ["src/good.ts"],
      issues: [expect.objectContaining({ kind: "write", file: "src/bad.ts" })],
    });
  });
});
