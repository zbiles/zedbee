import { LIMITS } from "../../settings/limits.js";
import { coverageEvidence } from "../../findings/coverage-evidence.js";
import { createHash } from "node:crypto";
import type {
  CheckResult,
  Finding,
  Observation,
} from "../../findings/types.js";
import { captureSnapshotRegistry } from "../../project/capture-snapshot-registry.js";
import { canonicalizeSnapshotRoot } from "../../project/snapshot-root.js";
import { ContainedFileSizeError } from "../../project/open-contained-file.js";
import { readContainedFile } from "../../project/read-contained-file.js";
import { CheckIncompleteError } from "../results/incomplete-error.js";
import {
  formattingTransformationRanges,
  intersectRanges,
} from "../prettier/format-diff.js";
import type { CheckRunContext } from "../contract/adapter.js";
import {
  analyzePythonSnapshot,
  type PythonCheck,
  type PythonDiagnostic,
  type PythonSnapshotResult,
} from "./engine.js";
import { createPythonBatch } from "./batch.js";
import { comparePythonDiagnostics } from "./attribution.js";
import { pythonChangedPaths } from "./selection.js";
import type { PythonCheckId } from "./adapters.js";
import type { PythonInstallation } from "./installation.js";

const engineCheck: Record<PythonCheckId, PythonCheck> = {
  lint: "lint",
  structuralSecurity: "security",
  cyclomaticComplexity: "complexity",
  readabilityComplexity: "readability",
  formatting: "formatting",
};
type Side = { result: PythonSnapshotResult; files: Record<string, string> };

export function createPythonAnalysis(
  installation: Extract<PythonInstallation, { status: "available" }>,
) {
  let batch: (() => Promise<{ baseline: Side; target: Side }>) | undefined;
  const side = async (
    context: CheckRunContext,
    which: "baseline" | "target",
  ): Promise<Side> => {
    const root =
      which === "baseline"
        ? context.snapshots.baselineDir
        : context.snapshots.targetDir;
    const selected = pythonChangedPaths(context.changeSet, which)
      .map((path) => ({
        path,
        checks: (Object.keys(engineCheck) as PythonCheckId[])
          .filter(
            (id) =>
              !(which === "baseline" && id === "formatting") &&
              !(
                id === "formatting" &&
                context.policyForFile("formatting", path, which).engine ===
                  "project"
              ) &&
              context.policyForFile(id, path, which).severity !== "off",
          )
          .map((id) => engineCheck[id]),
      }))
      .filter((file) => file.checks.length > 0);
    if (selected.length > 1000)
      throw new CheckIncompleteError({
        code: "PYTHON_SOURCE_LIMIT",
        message: "Python analysis selected more than 1000 files.",
        path: selected[1000]!.path,
        remediation:
          "Scan a smaller set of changed Python files or exclude files and retry.",
      });
    if (!selected.length) return { result: { files: [] }, files: {} };
    const registry = await captureSnapshotRegistry(
      await canonicalizeSnapshotRoot(root),
      selected.map((file) => file.path),
    );
    const files: Record<string, string> = {};
    const inputs = [];
    let bytes = 0;
    for (const { path, checks } of selected) {
      const entry = registry.exact(path);
      if (!entry || entry.kind !== "file")
        throw new CheckIncompleteError({
          code: "PYTHON_SOURCE_UNAVAILABLE",
          message: "A selected Python file could not be safely read.",
          path,
          remediation: "Check the selected file and scan again.",
        });
      let text: string;
      try {
        text = await readContainedFile(registry, path, {
          maxBytes: Math.max(
            1,
            Math.min(
              LIMITS.python.sourceBytes,
              LIMITS.python.sessionBytes - bytes,
            ),
          ),
          requireValidUtf8: true,
        });
      } catch (error) {
        if (error instanceof ContainedFileSizeError)
          throw new CheckIncompleteError({
            code: "PYTHON_SOURCE_LIMIT",
            message: "Selected Python source exceeds the analysis size limit.",
            path,
            remediation:
              "Scan a smaller set of changed Python files or exclude this file and retry.",
          });
        throw error;
      }
      bytes += Buffer.byteLength(text, "utf8");
      if (bytes > LIMITS.python.sessionBytes)
        throw new CheckIncompleteError({
          code: "PYTHON_SOURCE_LIMIT",
          message: "Selected Python source exceeds the analysis size limit.",
          path,
          remediation:
            "Scan a smaller set of changed Python files or exclude this file and retry.",
        });
      files[path] = text;
      inputs.push({
        path,
        text,
        policy: { checks, complexityThreshold: 0, readabilityThreshold: 0 },
      });
    }
    const result = inputs.length
      ? await analyzePythonSnapshot({
          executable: installation.executable,
          parserPath: installation.parser,
          files: inputs,
          signal: context.signal,
        })
      : { files: [] };
    return { result, files };
  };
  return async (
    id: PythonCheckId,
    context: CheckRunContext,
  ): Promise<CheckResult> => {
    batch ??= createPythonBatch((which) => side(context, which));
    const { baseline, target } = await batch();
    const check = engineCheck[id];
    const incomplete = [
      ...(id === "formatting" ? [] : baseline.result.files),
      ...target.result.files,
    ].find((file) => file.incompleteChecks?.includes(check));
    if (incomplete)
      throw new CheckIncompleteError({
        code: "PYTHON_PARSE_INCOMPLETE",
        message: "Python analysis could not parse a selected file.",
        path: incomplete.path,
        remediation: "Fix the syntax or exclude the file, then scan again.",
      });
    const findings: Finding[] = [];
    if (id === "formatting") {
      for (const file of target.result.files) {
        if (
          context.policyForFile(id, file.path, "target").severity === "off" ||
          file.formattedText === undefined
        )
          continue;
        const ranges = await formattingTransformationRanges(
          target.files[file.path]!,
          file.formattedText,
          { signal: context.signal },
        );
        for (const range of intersectRanges(
          ranges,
          context.changeSet.files.get(file.path)?.addedRanges ?? [],
        ))
          findings.push({
            id: createHash("sha256")
              .update(
                `python-format\0${file.path}\0${range.start}\0${range.end}`,
              )
              .digest("hex"),
            check: id,
            rule: "ruff-format",
            severity: "error",
            message: "Staged Python code does not match the managed format.",
            location: {
              file: file.path,
              startLine: range.start,
              endLine: range.end,
            },
            attribution: {
              kind: "transformation-diff",
              staged: true,
              evidence: ["Python formatting overlaps staged lines"],
            },
          });
      }
    } else if (id === "lint" || id === "structuralSecurity") {
      const observations = (
        snapshot: Side,
        which: "baseline" | "target",
      ): Observation[] =>
        snapshot.result.files.flatMap((file) =>
          context.policyForFile(id, file.path, which).severity === "off"
            ? []
            : file.diagnostics
                .filter((d) => d.check === check)
                .map((d) => ({
                  check: id,
                  rule: d.ruleId,
                  identity: d.ruleId,
                  severity: "error" as const,
                  message: d.message,
                  location: {
                    file: file.path,
                    startLine: d.line,
                    endLine: d.endLine,
                    startColumn: d.column,
                    endColumn: d.endColumn,
                  },
                })),
        );
      findings.push(
        ...comparePythonDiagnostics(
          observations(baseline, "baseline"),
          observations(target, "target"),
          baseline.files,
          target.files,
          context.changeSet,
        ),
      );
    } else {
      const old = new Map<string, PythonDiagnostic>();
      for (const file of baseline.result.files)
        for (const d of file.diagnostics)
          if (d.check === check && d.entity)
            old.set(`${file.path}\0${d.entity.identity}`, d);
      for (const file of target.result.files)
        for (const d of file.diagnostics) {
          if (d.check !== check || d.metric === undefined || !d.entity)
            continue;
          const policy = context.policyForFile(id, file.path, "target");
          if (policy.severity === "off" || d.metric <= policy.max) continue;
          const changed = context.changeSet.files.get(file.path);
          const previous = old.get(
            `${changed?.previousPath ?? file.path}\0${d.entity.identity}`,
          );
          const overlaps =
            changed?.addedRanges.some(
              (range) =>
                range.start <= d.entity!.endLine &&
                range.end >= d.entity!.startLine,
            ) ?? false;
          const staged =
            overlaps &&
            (previous?.metric === undefined ||
              previous.metric <= policy.max ||
              (policy.blockWorsening && d.metric > previous.metric));
          findings.push({
            id: createHash("sha256")
              .update(`${id}\0${file.path}\0${d.entity.identity}`)
              .digest("hex"),
            check: id,
            rule: d.ruleId,
            severity: "error",
            message: `Python complexity is ${d.metric}; the configured limit is ${policy.max}.`,
            location: {
              file: file.path,
              startLine: d.line,
              endLine: d.endLine,
            },
            attribution: {
              kind: staged ? "metric-delta" : "none",
              staged,
              evidence: staged
                ? [
                    "The changed Python function exceeds its configured complexity limit",
                  ]
                : [],
            },
          });
        }
    }
    return {
      checkId: id,
      ...(context.baseComparison !== true
        ? {}
        : {
            coverageEvidence: coverageEvidence("selected", [
              ...(id === "formatting"
                ? []
                : baseline.result.files
                    .filter(
                      (file) =>
                        context.policyForFile(id, file.path, "baseline")
                          .severity !== "off",
                    )
                    .map((file) => file.path)),
              ...target.result.files
                .filter(
                  (file) =>
                    context.policyForFile(id, file.path, "target").severity !==
                      "off" &&
                    (id !== "formatting" || file.formattedText !== undefined),
                )
                .map((file) => file.path),
            ]),
          }),
      target: context.target.id,
      status: "completed",
      durationMs: 0,
      findings,
    };
  };
}
