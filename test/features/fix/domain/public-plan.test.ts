import { fixPlanItem } from "../../../helpers/fix-plan.js";
import { expect, it } from "vitest";
import { renderPlanText } from "../../../../src/features/fix/domain/presentation.js";
import {
  createPublicPlan,
  renderFixPlanJson,
} from "../../../../src/features/fix/domain/public-plan.js";
import type {
  FixPlanItem,
  WorkingFilePreview,
} from "../../../../src/features/fix/contract/types.js";

it("groups items once when projecting hundreds of file summaries", () => {
  let pathReads = 0;
  const files = new Map<string, WorkingFilePreview>();
  const items: FixPlanItem[] = [];
  for (let index = 0; index < 500; index++) {
    const path = `src/${index}.ts`;
    files.set(path, {
      path,
      content: "private source",
      sha256: "private digest",
      mode: 0o644,
      hasUnstagedChanges: false,
    });
    items.push(
      fixPlanItem({
        get file() {
          pathReads++;
          return path;
        },
        findingIds: [`finding-${index}`],
        blocking: 1,
      }),
    );
  }
  const plan = createPublicPlan({
    selected: ["lint"],
    items,
    workingFiles: files,
    checks: [],
  });
  expect(plan.summary).toEqual({
    fixes: 500,
    files: 500,
    blocking: 500,
    warnings: 0,
    skipped: 0,
  });
  expect(plan.files.every((file) => file.applicableFixes === 1)).toBe(true);
  expect(pathReads).toBeLessThanOrEqual(items.length * 3);
  expect(JSON.stringify(plan)).not.toContain("private source");
});

it("retains legacy per-finding and whole-file fix counts in text and JSON", () => {
  const source: WorkingFilePreview = {
    path: "one.ts",
    sha256: "abc",
    content: "",
    mode: 420,
    hasUnstagedChanges: false,
  };
  const base = {
    file: source.path,
    blocking: 0,
    warnings: 0,
    status: "applicable" as const,
  };
  const plan = createPublicPlan({
    selected: ["lint", "formatting"],
    items: [
      {
        ...base,
        checkId: "lint",
        scope: "finding",
        findingIds: ["a", "b"],
        fixes: 2,
      },
      {
        ...base,
        checkId: "formatting",
        scope: "working-file",
        findingIds: ["a", "b"],
        fixes: 1,
      },
    ],
    workingFiles: new Map([[source.path, source]]),
    checks: [],
  });
  expect(JSON.parse(renderFixPlanJson(plan)).summary.fixes).toBe(3);
  expect(renderPlanText(plan)).toContain("3 fixes across 1 file");
});
