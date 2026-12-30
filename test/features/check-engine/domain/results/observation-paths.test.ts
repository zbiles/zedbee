import { describe, expect, it, vi } from "vitest";
import * as fsPromises from "node:fs/promises";
import { join } from "node:path";
import { observationCheckResult } from "../../../../../src/features/check-engine/domain/results/observation-result.js";
import { createInspectionFixture } from "../../../../core/project/fixture.js";
import {
  context,
  located,
} from "../../../../core/checks/results/observation-fixture.js";

const metricWork = vi.hoisted(() => ({ entityIdentityReads: 0 }));

vi.mock(
  "../../../../../src/core/findings/attribution/entities.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../../src/core/findings/attribution/entities.js")
      >();
    return {
      ...actual,
      collectChangedEntities: (
        ...args: Parameters<typeof actual.collectChangedEntities>
      ) =>
        actual.collectChangedEntities(...args).map((entity) => ({
          ...entity,
          get identity() {
            metricWork.entityIdentityReads++;
            return entity.identity;
          },
        })),
    };
  },
);

// Count actual filesystem work, retaining containment and identity checks.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readdir: vi.fn(actual.readdir),
    lstat: vi.fn(actual.lstat),
  };
});

describe("observationCheckResult", () => {
  it("inventories only unique reported paths across workspace results", async () => {
    const rootTarget = {
      id: ".",
      kind: "repository" as const,
      relativeRoot: ".",
    };
    const runContext = await context("lint", rootTarget, {
      severity: "error",
      when: "relevant",
    });
    // Unrelated inventory size must not multiply filesystem work per check target.
    for (let index = 0; index < 40; index++)
      await fsPromises.writeFile(
        join(runContext.snapshots.targetDir, `unrelated-${index}.txt`),
        "unrelated",
      );
    vi.mocked(fsPromises.readdir).mockClear();
    vi.mocked(fsPromises.lstat).mockClear();
    for (const root of ["apps/web", "packages/core", "links/linked"]) {
      const target = {
        id: root,
        kind: "workspace" as const,
        relativeRoot: root,
      };
      const observation = located("lint", `${root}/src/index.ts`);
      const result = await observationCheckResult(
        "lint",
        {
          checkId: "lint",
          target,
          baselineObservations: [],
          targetObservations: [
            observation,
            { ...observation, identity: "second-rule" },
          ],
        },
        { ...runContext, target },
        false,
      );
      expect(result.status).toBe("completed");
    }
    expect(fsPromises.readdir).not.toHaveBeenCalled();
    expect(vi.mocked(fsPromises.lstat).mock.calls.length).toBeLessThan(50);
  });

  it.each(["node_modules/dependency/private.ts", "ignored-alias/private.ts"])(
    "continues rejecting observation paths excluded from inventories: %s",
    async (file) => {
      const target = {
        id: ".",
        kind: "repository" as const,
        relativeRoot: ".",
      };
      const runContext = await context("lint", target, {
        severity: "error",
        when: "relevant",
      });
      await fsPromises.mkdir(
        join(runContext.snapshots.targetDir, "node_modules/dependency"),
        { recursive: true },
      );
      await fsPromises.writeFile(
        join(
          runContext.snapshots.targetDir,
          "node_modules/dependency/private.ts",
        ),
        "private source",
      );
      await fsPromises.symlink(
        join(runContext.snapshots.targetDir, "node_modules/dependency"),
        join(runContext.snapshots.targetDir, "ignored-alias"),
        process.platform === "win32" ? "junction" : undefined,
      );
      await expect(
        observationCheckResult(
          "lint",
          {
            checkId: "lint",
            target,
            baselineObservations: [],
            targetObservations: [located("lint", file)],
          },
          runContext,
          false,
        ),
      ).rejects.toThrow();
    },
  );

  it("rejects an observation through an external symlink without traversing other paths", async () => {
    const target = { id: ".", kind: "repository" as const, relativeRoot: "." };
    const runContext = await context("lint", target, {
      severity: "error",
      when: "relevant",
    });
    const outside = await createInspectionFixture();
    await outside.write("private.ts", "private source");
    await fsPromises.symlink(
      join(outside.root, "private.ts"),
      join(runContext.snapshots.targetDir, "escape.ts"),
    );
    await expect(
      observationCheckResult(
        "lint",
        {
          checkId: "lint",
          target,
          baselineObservations: [],
          targetObservations: [located("lint", "escape.ts")],
        },
        runContext,
        false,
      ),
    ).rejects.toThrow();
  });

  it.each([
    [".", "src/index.ts", "reports"],
    ["reports", "reports/src/index.ts", "."],
    ["apps/web/nested", "apps/web/nested/src/index.ts", "apps/web"],
    ["reports-archive", "reports-archive/src/index.ts", "reports"],
  ])(
    "assigns %s files to their most specific workspace",
    async (owner, file, other) => {
      const target = {
        id: owner,
        kind: "workspace" as const,
        relativeRoot: owner,
      };
      const runContext = await context("lint", target, {
        severity: "error",
        when: "relevant",
      });
      const observation = located("lint", file);

      await expect(
        observationCheckResult(
          "lint",
          {
            checkId: "lint",
            target,
            baselineObservations: [observation],
            targetObservations: [observation],
          },
          runContext,
          true,
        ),
      ).resolves.toMatchObject({
        status: "completed",
        target: owner,
        findings: [
          {
            location: { file },
            attribution: { staged: false },
          },
        ],
      });

      const wrongTarget = {
        id: other,
        kind: "workspace" as const,
        relativeRoot: other,
      };
      for (const side of ["baseline", "target"] as const) {
        await expect(
          observationCheckResult(
            "lint",
            {
              checkId: "lint",
              target: wrongTarget,
              baselineObservations: side === "baseline" ? [observation] : [],
              targetObservations: side === "target" ? [observation] : [],
            },
            { ...runContext, target: wrongTarget },
            true,
          ),
        ).rejects.toThrow(
          `Observation path does not belong to its ${side} target`,
        );
      }
    },
  );

  it("rejects target and baseline paths not owned by the exact workspace", async () => {
    const target = {
      id: "apps/web",
      kind: "workspace" as const,
      relativeRoot: "apps/web",
    };
    const runContext = await context("lint", target, {
      severity: "error",
      when: "relevant",
    });

    await expect(
      observationCheckResult(
        "lint",
        {
          checkId: "lint",
          target,
          baselineObservations: [],
          targetObservations: [located("lint", "apps/web/nested/src/index.ts")],
        },
        runContext,
        true,
      ),
    ).rejects.toThrow(TypeError);

    await expect(
      observationCheckResult(
        "lint",
        {
          checkId: "lint",
          target,
          baselineObservations: [located("lint", "packages/core/src/index.ts")],
          targetObservations: [],
        },
        runContext,
        true,
      ),
    ).rejects.toThrow(TypeError);
  });

  it("rejects unknown snapshot paths before attribution", async () => {
    const target = { id: ".", kind: "repository" as const, relativeRoot: "." };
    const runContext = await context("lint", target, {
      severity: "error",
      when: "relevant",
    });

    await expect(
      observationCheckResult(
        "lint",
        {
          checkId: "lint",
          target,
          baselineObservations: [],
          targetObservations: [located("lint", "src/missing.ts")],
        },
        runContext,
        false,
      ),
    ).rejects.toThrow(TypeError);
  });

  it("accepts a linked workspace alias but rejects its canonical sibling path", async () => {
    const target = {
      id: "links/linked",
      kind: "workspace" as const,
      relativeRoot: "links/linked",
    };
    const runContext = await context("lint", target, {
      severity: "error",
      when: "relevant",
    });
    const accepted = await observationCheckResult(
      "lint",
      {
        checkId: "lint",
        target,
        baselineObservations: [],
        targetObservations: [located("lint", "links/linked/src/index.ts")],
      },
      runContext,
      false,
    );

    expect(accepted.status).toBe("completed");
    await expect(
      observationCheckResult(
        "lint",
        {
          checkId: "lint",
          target,
          baselineObservations: [],
          targetObservations: [
            located("lint", "packages/linked-real/src/index.ts"),
          ],
        },
        runContext,
        false,
      ),
    ).rejects.toThrow(TypeError);
  });
});
