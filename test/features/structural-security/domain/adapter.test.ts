import { unlink, symlink } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";
import { observationCheckResult } from "../../../../src/features/check-engine/domain/results/observation-result.js";
import { structuralSecurityAdapter } from "../../../../src/features/structural-security/domain/adapter.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import type {
  ChangeSet,
  ChangedFile,
} from "../../../../src/core/git/change-set.js";
import * as sourceReads from "../../../../src/core/files/read-contained-file.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { createInspectionFixtures } from "../../../core/project/fixture.js";
import { changeSetOf } from "../../../helpers/change-set.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";

async function structuralSecurityContext() {
  const { baseline, staged, live } = await createInspectionFixtures();
  const safe = "export const existing = eval(existingInput);\n";
  for (const fixture of [baseline, staged, live]) {
    await fixture.writeJson("package.json", { name: "fixture", private: true });
    await fixture.write("src/security.ts", safe);
    await fixture.write(
      "src/untouched.ts",
      "export const untouched = eval(untouchedInput);\n",
    );
  }
  await staged.write(
    "src/security.ts",
    `${safe}export const added = eval(stagedInput);\n`,
  );
  // The live tree is deliberately safer than the exact staged snapshot.
  await live.write("src/security.ts", "export const added = 1;\n");

  const changedFile: ChangedFile = {
    path: "src/security.ts",
    status: "modified",
    addedRanges: [{ start: 2, end: 2 }],
  };
  const changeSet: ChangeSet = {
    files: new Map([[changedFile.path, changedFile]]),
    isEmpty: false,
    containsAddedLine(file, line) {
      return file === changedFile.path && line === 2;
    },
  };
  const config = resolveConfig({ schemaVersion: 2, profile: "recommended" });
  return {
    fixtures: { baseline, staged, live },
    run: {
      repositoryRoot: live.root,
      changeSet,
      config,
      snapshots: {
        baselineDir: baseline.root,
        targetDir: staged.root,
        baselineRef: "HEAD",
        targetRef: "index",
        unsupportedEntries: [],
      },
      baselineInspection: await inspectRepository(baseline.root),
      targetInspection: await inspectRepository(staged.root),
      target: { id: ".", kind: "workspace", relativeRoot: "." },
      policy: config.checks.structuralSecurity,
      policyForFile: testFilePolicyResolver(config),
      signal: new AbortController().signal,
    } satisfies CheckRunContext,
  };
}

describe("structuralSecurityAdapter", () => {
  it("reports a new problem directly above a similar old one", async () => {
    const { fixtures, run } = await structuralSecurityContext();
    await fixtures.staged.write(
      "src/security.ts",
      "export const incoming = eval(incomingInput);\nexport const existing = eval(existingInput);\n",
    );
    const changeSet = changeSetOf([
      {
        path: "src/security.ts",
        status: "modified",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ]);
    const context = { ...run, changeSet };
    const set = await structuralSecurityAdapter.collect(context);
    const { findings } = await observationCheckResult(
      "structuralSecurity",
      set,
      context,
      true,
    );
    expect(
      findings
        .filter(({ attribution }) => attribution.staged)
        .map(({ location }) => location?.startLine),
    ).toEqual([1]);
  });

  it("reads one selected source at a time without retaining a batch", async () => {
    const { run } = await structuralSecurityContext();
    const read = sourceReads.readContainedFile;
    let active = 0;
    let peak = 0;
    let count = 0;
    const spy = vi
      .spyOn(sourceReads, "readContainedFile")
      .mockImplementation(async (...args) => {
        if (!args[1].endsWith(".ts")) return read(...args);
        count += 1;
        active += 1;
        peak = Math.max(peak, active);
        try {
          await setImmediate();
          return await read(...args);
        } finally {
          active -= 1;
        }
      });
    onTestFinished(() => spy.mockRestore());
    await structuralSecurityAdapter.collect({
      ...run,
      policyForFile: (...args) => ({
        ...run.policyForFile(...args),
        when: "always",
      }),
    });
    expect(count).toBeGreaterThan(2);
    expect(peak).toBe(1);
    expect(active).toBe(0);
  });

  it("does not parse unrelated unchanged files", async () => {
    const { fixtures, run } = await structuralSecurityContext();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write("src/untouched.ts", "export const invalid = &;\n");
    }
    const collected = await structuralSecurityAdapter.collect(run);
    expect(collected.targetObservations).toHaveLength(2);
    expect(collected.baselineObservations).toHaveLength(1);
    const base = await structuralSecurityAdapter.collect({
      ...run,
      baseComparison: true,
    });
    expect(base.coverageEvidence).toEqual({
      kind: "selected",
      paths: ["src/security.ts"],
      total: 1,
    });
    expect(collected.coverageEvidence).toBeUndefined();
    expect(
      collected.targetObservations.every(
        ({ location }) => location?.file === "src/security.ts",
      ),
    ).toBe(true);
  });

  it("analyzes exact baseline and staged snapshots and attributes only a new changed range", async () => {
    const { run } = await structuralSecurityContext();

    await expect(structuralSecurityAdapter.inspect(run)).resolves.toMatchObject(
      {
        applies: true,
        executionClass: "lightweight",
        requiresBaseline: true,
        targets: [{ id: ".", kind: "workspace", relativeRoot: "." }],
      },
    );
    const collected = await structuralSecurityAdapter.collect(run);
    const result = await observationCheckResult(
      "structuralSecurity",
      collected,
      run,
      true,
    );

    expect(collected.targetObservations).toHaveLength(2);
    expect(
      result.findings
        .filter(({ attribution }) => attribution.staged)
        .map(({ attribution, location, rule }) => ({
          staged: attribution.staged,
          file: location?.file,
          line: location?.startLine,
          rule,
        })),
    ).toEqual([
      {
        staged: true,
        file: "src/security.ts",
        line: 2,
        rule: "direct-eval",
      },
    ]);
    expect(
      result.findings
        .filter(({ attribution }) => !attribution.staged)
        .map(({ location }) => `${location?.file}:${location?.startLine}`),
    ).toEqual(["src/security.ts:1"]);
  });

  it("fails closed when an inspected snapshot does not match the supplied inspection", async () => {
    const { fixtures, run } = await structuralSecurityContext();
    const mismatched = await inspectRepository(fixtures.live.root);

    await expect(
      structuralSecurityAdapter.collect({
        ...run,
        targetInspection: mismatched,
      }),
    ).rejects.toThrow("Structural security analysis failed.");
  });

  it("fails closed when a source path is swapped after inspection", async () => {
    const { fixtures, run } = await structuralSecurityContext();
    const sourcePath = join(fixtures.staged.root, "src/security.ts");
    await unlink(sourcePath);
    await symlink(join(fixtures.live.root, "src/security.ts"), sourcePath);

    await expect(structuralSecurityAdapter.collect(run)).rejects.toThrow(
      "Structural security analysis failed.",
    );
  });

  it("identifies the staged file that the managed parser cannot read", async () => {
    const { fixtures, run } = await structuralSecurityContext();
    await fixtures.staged.write(
      "src/security.ts",
      "export const broken = &;\n",
    );

    await expect(structuralSecurityAdapter.collect(run)).rejects.toMatchObject({
      name: "CheckIncompleteError",
      code: "STRUCTURAL_SECURITY_PARSE_FAILED",
      message: "Structural security could not parse a staged source file.",
      path: "src/security.ts",
      remediation:
        "Verify that this file uses valid JavaScript or TypeScript syntax, then retry. If the project accepts this syntax, report a Zedbee parser compatibility issue.",
    });
  });

  it("needs the earlier version only to compare findings", async () => {
    const { fixtures, run } = await structuralSecurityContext();
    await fixtures.baseline.write("src/security.ts", "const bad = ;\n");
    await expect(structuralSecurityAdapter.collect(run)).rejects.toMatchObject({
      code: "STRUCTURAL_SECURITY_PARSE_FAILED",
      message: "Structural security could not parse a baseline source file.",
    });

    await fixtures.staged.write("src/security.ts", "export const fixed = 1;\n");
    await expect(structuralSecurityAdapter.collect(run)).resolves.toMatchObject(
      { baselineObservations: [], targetObservations: [] },
    );
  });

  it("collects parse failures from every selected staged file", async () => {
    const { fixtures, run } = await structuralSecurityContext();
    await fixtures.staged.write("src/security.ts", "const bad = ;\n");
    await fixtures.staged.write(
      "src/another.d.ts",
      "// 🐝\r\ndeclare const bad: ;\r\n",
    );
    const added: ChangedFile = {
      path: "src/another.d.ts",
      status: "added",
      addedRanges: [{ start: 1, end: 2 }],
    };
    await expect(
      structuralSecurityAdapter.collect({
        ...run,
        changeSet: {
          ...run.changeSet,
          files: new Map([...run.changeSet.files, [added.path, added]]),
        },
        targetInspection: await inspectRepository(fixtures.staged.root),
      }),
    ).rejects.toMatchObject({
      code: "STRUCTURAL_SECURITY_PARSE_FAILED",
      paths: ["src/another.d.ts", "src/security.ts"],
      parseFailures: {
        files: [
          {
            path: "src/another.d.ts",
            snapshot: "staged",
            line: 2,
            column: 20,
            reason: "Type expected.",
          },
          {
            path: "src/security.ts",
            snapshot: "staged",
            line: 1,
            column: 13,
            reason: "Expression expected.",
          },
        ],
        omitted: 0,
      },
    });
  });

  it("analyzes valid import-type syntax while retaining structural rule coverage", async () => {
    const { fixtures, run } = await structuralSecurityContext();
    const source = [
      "declare const importOriginal: <T>() => T;",
      'const actual = await importOriginal<typeof import("node:fs")>();',
      "export const insecure = (input: string) => eval(input);",
      "void actual;",
      "",
    ].join("\n");
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write("src/security.ts", source);
    }
    const context = {
      ...run,
      baselineInspection: await inspectRepository(fixtures.baseline.root),
      targetInspection: await inspectRepository(fixtures.staged.root),
    };

    const collected = await structuralSecurityAdapter.collect(context);

    expect(collected.targetObservations).toContainEqual(
      expect.objectContaining({
        rule: "direct-eval",
        location: expect.objectContaining({
          file: "src/security.ts",
          startLine: 3,
        }),
      }),
    );
  });

  it("preserves exact coordinates across astral Unicode and nested import types", async () => {
    const { fixtures, run } = await structuralSecurityContext();
    const source =
      'declare const f: <T>() => T; const x = await f<typeof import("./😀").Factory<typeof import("./nested").Value>>(); eval(input);';
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write("src/security.ts", source);
    }
    const context = {
      ...run,
      baselineInspection: await inspectRepository(fixtures.baseline.root),
      targetInspection: await inspectRepository(fixtures.staged.root),
    };

    const collected = await structuralSecurityAdapter.collect(context);

    expect(collected.targetObservations).toContainEqual(
      expect.objectContaining({
        rule: "direct-eval",
        identity: "direct-eval:src/security.ts:1:115:1:126",
        location: {
          file: "src/security.ts",
          startLine: 1,
          startColumn: 115,
          endLine: 1,
          endColumn: 126,
        },
      }),
    );
  });
});
