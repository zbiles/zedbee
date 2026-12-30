import { createFilePolicyResolver } from "../../core/configuration/file-policy.js";
import type { CheckId } from "../../core/catalog/check-ids.js";
import type { SourceMoveFile } from "../../core/findings/attribution/move-entities.js";
import {
  buildSourceMoveMap,
  type SourceMoveMap,
} from "../../core/findings/attribution/source-moves.js";
import {
  analysisKey,
  analysisStore,
} from "../../core/findings/analysis-reuse.js";
import { ContainedFileSizeError } from "../../core/project/open-contained-file.js";
import { LIMITS } from "../../shared/settings/limits.js";
import type { CheckRunContext } from "../contract/adapter.js";
import {
  selectedChangedPaths,
  workspaceSourceFiles,
} from "../project/changed-file-paths.js";
import {
  captureMoveSources,
  isMovableSourcePath,
  type MoveSources,
} from "./move-source-capture.js";

const syntaxMoves = Symbol("selected source syntax moves v1");
const matchedMoves = Symbol("policy-equivalent captured source moves v1");

type MoveFiles = Readonly<Record<string, SourceMoveFile>>;

/**
 * One ordinary source edit cannot supply a different file with a donor, so
 * optional capture is skipped before reading or parsing either side.
 * Single-file syntax-local diagnostic mapping is deferred to result attribution.
 */
function canMoveBetweenFiles(changeSet: CheckRunContext["changeSet"]): boolean {
  let sourceChanges = 0;
  for (const file of changeSet.files.values()) {
    if (
      !isMovableSourcePath(file.path) &&
      !isMovableSourcePath(file.previousPath ?? "")
    )
      continue;
    sourceChanges++;
    if (file.status === "renamed" || sourceChanges > 1) return true;
  }
  return false;
}

/** Adds the identity of the policy each file had on its own side. */
function withPolicies(
  sources: MoveSources,
  context: CheckRunContext,
  check: CheckId,
): Readonly<{ baseline: MoveFiles; target: MoveFiles }> {
  // Renames normally resolve baseline policy at the new path. Movement also
  // requires policy parity at the old path, before that rename projection.
  const baselinePolicy = createFilePolicyResolver(
    context.filePolicyConfig ?? context.config,
    { ...context.changeSet, files: new Map() },
  );
  const identified = (side: "baseline" | "target") =>
    Object.fromEntries(
      Object.entries(sources[side]).map(([file, value]) => [
        file,
        {
          ...value,
          policyIdentity:
            analysisKey([
              context.policyForFile(check, file, side),
              side === "baseline"
                ? baselinePolicy(check, file, side)
                : context.policyForFile(check, file, side),
            ]) ?? `uncomparable:${side}:${file}`,
        },
      ]),
    );
  return { baseline: identified("baseline"), target: identified("target") };
}

/**
 * Syntax and occurrence accounting are independent of check policy. Their
 * bounded index is built once and reused across both metrics and React.
 */
function syntaxMoveMap(
  sources: MoveSources,
  context: CheckRunContext,
  key: string | undefined,
): SourceMoveMap {
  const store = analysisStore<SourceMoveMap>(syntaxMoves);
  const retained = key === undefined ? undefined : store?.get(key);
  if (retained !== undefined) return retained;
  const withoutPolicy = (side: "baseline" | "target") =>
    Object.fromEntries(
      Object.entries(sources[side]).map(([file, value]) => [
        file,
        { ...value, policyIdentity: "syntax" },
      ]),
    );
  const syntax = buildSourceMoveMap({
    baseline: withoutPolicy("baseline"),
    target: withoutPolicy("target"),
    changes: context.changeSet.files,
    signal: context.signal,
  });
  if (key !== undefined)
    store?.set(key, syntax, LIMITS.sourceMoves.totalBytes * 6);
  return syntax;
}

/** Keeps only the syntax moves whose two files are under equivalent policy. */
function policyEquivalentMoves(
  sources: MoveSources,
  context: CheckRunContext,
  check: CheckId,
  key: string | undefined,
): SourceMoveMap {
  const { baseline, target } = withPolicies(sources, context, check);
  const store = analysisStore<SourceMoveMap>(matchedMoves);
  const identities = (files: MoveFiles) =>
    Object.entries(files).map(([file, value]) => [file, value.policyIdentity]);
  const mapKey = analysisKey([key, identities(baseline), identities(target)]);
  const retained = mapKey === undefined ? undefined : store?.get(mapKey);
  if (retained !== undefined) return retained;
  const syntax = syntaxMoveMap(sources, context, key);
  const equivalent = (pair: SourceMoveMap["pairs"][number]) =>
    baseline[pair.baseline.entity.file]?.policyIdentity ===
    target[pair.target.entity.file]?.policyIdentity;
  const result: SourceMoveMap = {
    ...syntax,
    pairs: syntax.pairs.filter(equivalent),
    unmatched: [
      ...syntax.unmatched,
      ...syntax.pairs
        .filter((pair) => !equivalent(pair))
        .map((pair) => pair.target),
    ],
  };
  if (mapKey !== undefined)
    store?.set(mapKey, result, LIMITS.sourceMoves.totalBytes * 6);
  return result;
}

/** No checkout reads or repository-wide inventory: only changed snapshot members. */
export async function sourceMoves(
  context: CheckRunContext,
  check: CheckId,
  options: { readonly crossFileOnly?: boolean } = {},
): Promise<SourceMoveMap> {
  context.signal.throwIfAborted();
  if (options.crossFileOnly === true && !canMoveBetweenFiles(context.changeSet))
    return { pairs: [], ambiguous: [], unmatched: [], diagnostics: [] };
  const repositoryContext = {
    ...context,
    target: { id: ".", kind: "repository" as const, relativeRoot: "." },
  };
  const selected = {
    baseline: selectedChangedPaths(repositoryContext, check, "baseline"),
    target: selectedChangedPaths(repositoryContext, check, "target"),
  };
  const key = analysisKey([
    context.snapshots.baselineDir,
    context.snapshots.targetDir,
    [...context.changeSet.files.values()],
    [...selected.baseline],
    [...selected.target],
  ]);
  const captured = captureMoveSources(context, selected, key);
  try {
    return policyEquivalentMoves(await captured, context, check, key);
  } catch (error) {
    context.signal.throwIfAborted();
    return {
      pairs: [],
      ambiguous: [],
      unmatched: [],
      diagnostics: [
        error instanceof RangeError || error instanceof ContainedFileSizeError
          ? "SOURCE_MOVE_BUDGET_EXCEEDED"
          : "SOURCE_MOVE_CAPTURE_UNAVAILABLE",
      ],
    };
  }
}

export function workspaceOwns(
  context: CheckRunContext,
  side: "baseline" | "target",
  file: string,
): boolean {
  const inspection =
    side === "baseline" ? context.baselineInspection : context.targetInspection;
  return workspaceSourceFiles(inspection, context.target.relativeRoot).has(
    file,
  );
}
