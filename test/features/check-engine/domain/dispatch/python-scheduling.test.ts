import { describe, expect, it } from "vitest";
import { shouldScheduleTarget } from "../../../../../src/features/check-engine/domain/dispatch/policy-scheduling.js";
import type { InspectionContext } from "../../../../../src/core/checks/contract/adapter.js";
import type { CheckTarget } from "../../../../../src/core/catalog/check-target.js";
import type { FilePolicyResolver } from "../../../../../src/core/configuration/file-policy.js";

const target: CheckTarget = {
  id: "Python (managed)",
  kind: "repository",
  relativeRoot: ".",
};
const policy = { severity: "error", when: "relevant" } as const;
const resolver = (() => policy) as FilePolicyResolver;

describe("Python target scheduling", () => {
  it("schedules a changed Python file without a JavaScript workspace", async () => {
    const context = {
      changeSet: {
        isEmpty: false,
        files: new Map([
          [
            "app.py",
            {
              path: "app.py",
              status: "modified",
              addedRanges: [{ start: 1, end: 1 }],
            },
          ],
        ]),
      },
      targetInspection: { workspaces: [], lockfiles: [] },
    } as unknown as InspectionContext;
    expect(
      await shouldScheduleTarget({
        checkId: "lint",
        target,
        targetPolicy: policy,
        context,
        policyForFile: resolver,
      }),
    ).toBe(true);
  });
});

it("does not schedule excluded or JavaScript-only files", async () => {
  const context = {
    changeSet: {
      isEmpty: false,
      files: new Map([
        [
          "app.py",
          {
            path: "app.py",
            status: "modified",
            addedRanges: [{ start: 1, end: 1 }],
          },
        ],
        [
          "app.ts",
          {
            path: "app.ts",
            status: "modified",
            addedRanges: [{ start: 1, end: 1 }],
          },
        ],
      ]),
    },
    targetInspection: { workspaces: [], lockfiles: [] },
  } as unknown as InspectionContext;
  const excludePython = ((_: string, file: string) =>
    file.endsWith(".py")
      ? { ...policy, severity: "off" }
      : policy) as FilePolicyResolver;
  expect(
    await shouldScheduleTarget({
      checkId: "lint",
      target,
      targetPolicy: policy,
      context,
      policyForFile: excludePython,
    }),
  ).toBe(false);
});

it("leaves Python formatting to the explicitly selected project formatter", async () => {
  const context = {
    changeSet: {
      isEmpty: false,
      files: new Map([
        [
          "app.py",
          {
            path: "app.py",
            status: "modified",
            addedRanges: [{ start: 1, end: 1 }],
          },
        ],
      ]),
    },
    targetInspection: { workspaces: [], lockfiles: [] },
  } as unknown as InspectionContext;
  const project = (() => ({
    ...policy,
    engine: "project",
  })) as FilePolicyResolver;
  expect(
    await shouldScheduleTarget({
      checkId: "formatting",
      target,
      targetPolicy: { ...policy, engine: "project", settings: {} } as never,
      context,
      policyForFile: project,
    }),
  ).toBe(false);
});
