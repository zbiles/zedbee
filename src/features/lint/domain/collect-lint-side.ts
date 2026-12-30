import { compareObservations } from "../../../core/findings/observation-order.js";
import { contextSnapshot } from "../../../core/checks/project/snapshot-side.js";
import { prepareLintSide, type LintSideRequest } from "./prepare-lint-side.js";
import type { Linter } from "eslint";
import type { SnapshotLocationObservations } from "../../../core/findings/attribution/pair-locations.js";
import type { Observation } from "../../../core/findings/types.js";
import { readContainedFile } from "../../../core/project/read-contained-file.js";
import { captureSnapshotRegistry } from "../../../core/project/capture-snapshot-registry.js";
import { MANAGED_TYPESCRIPT_PATH } from "../../../core/project/source-paths.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import {
  validatedBatchResults,
  InvalidEslintBatch,
  convertEslintMessage,
} from "../../managed-eslint/index.js";
import {
  type PreparedLintSide,
  type LintBatch,
  type LintEslintEngineFactory,
  lintEngineOptions,
  lintBatches,
} from "./lint-batches.js";
import {
  type LintBatchScope,
  typedFailure,
  lintBatchFailure,
} from "./lint-failure.js";

function isLocationlessFatal(message: Linter.LintMessage): boolean {
  return (
    message.fatal === true &&
    (!Number.isSafeInteger(message.line) || message.line < 1)
  );
}

interface LintRun {
  readonly engineFactory: LintEslintEngineFactory;
  readonly signal: AbortSignal;
  readonly scope: LintBatchScope;
}

async function lintBatchObservations(
  prepared: PreparedLintSide,
  group: PreparedLintSide["groups"][number],
  batch: LintBatch,
  { engineFactory, signal, scope }: LintRun,
): Promise<Observation[]> {
  try {
    const engine = engineFactory(lintEngineOptions(prepared, group, batch));
    const results = await engine.lintFiles([...batch.files]);
    signal.throwIfAborted();
    const observations: Observation[] = [];
    for (const { file: path, result } of validatedBatchResults(
      prepared.canonicalRoot,
      batch.files,
      results,
    )) {
      if (
        MANAGED_TYPESCRIPT_PATH.test(path) &&
        result.messages.some(isLocationlessFatal)
      ) {
        throw typedFailure({
          side: scope.side,
          ref: scope.ref,
          files: [path],
          projectPaths: scope.projectPaths,
          reason: "parser",
        });
      }
      observations.push(
        ...result.messages.map((message) =>
          convertEslintMessage(path, message, prepared.canonicalRoot),
        ),
      );
    }
    return observations;
  } catch (error) {
    signal.throwIfAborted();
    throw lintBatchFailure(error, batch.files, scope, {
      reason:
        error instanceof InvalidEslintBatch ? "invalid-response" : "execution",
      untypedMessage: "Managed lint analysis failed.",
    });
  }
}

/** Reads each observed file once, in bounded batches, sharing one registry. */
async function observedSourceFiles(
  prepared: PreparedLintSide,
  observations: readonly Observation[],
  signal: AbortSignal,
): Promise<Record<string, string>> {
  const paths = [
    ...new Set(
      observations.flatMap((observation) =>
        observation.location === undefined ? [] : [observation.location.file],
      ),
    ),
  ];
  const unread = paths.filter((path) => prepared.files?.[path] === undefined);
  const read = new Map<string, string>();
  if (unread.length > 0) {
    signal.throwIfAborted();
    const registry = await captureSnapshotRegistry(prepared.canonicalRoot);
    for (
      let start = 0;
      start < unread.length;
      start += LIMITS.concurrency.fileReads
    ) {
      signal.throwIfAborted();
      const batch = unread.slice(start, start + LIMITS.concurrency.fileReads);
      const settled = await Promise.allSettled(
        batch.map((path) => readContainedFile(registry, path)),
      );
      // The earliest failing path in observation order decides the error.
      for (const [index, result] of settled.entries()) {
        if (result.status === "rejected") throw result.reason;
        read.set(batch[index]!, result.value);
      }
    }
  }
  return Object.fromEntries(
    paths.map((path): [string, string] => [
      path,
      prepared.files?.[path] ?? read.get(path)!,
    ]),
  );
}

/** Lints one snapshot side and keeps the source its observations point at. */
export async function collectLintSide(
  request: Omit<LintSideRequest, "operation">,
  engineFactory: LintEslintEngineFactory,
  selected?: Set<string>,
): Promise<SnapshotLocationObservations> {
  const { context, side } = request;
  const { signal } = context;
  const prepared = await prepareLintSide({ ...request, operation: "collect" });
  if (prepared === undefined)
    return { observations: Object.freeze([]), files: {} };
  const run: LintRun = {
    engineFactory,
    signal,
    scope: {
      side,
      ref: contextSnapshot(context, side).ref,
      projectPaths: prepared.projectPaths,
      operation: "collect",
    },
  };
  const observations: Observation[] = [];
  for (const group of prepared.groups) {
    signal.throwIfAborted();
    for (const batch of lintBatches(prepared, group.files)) {
      if (selected !== undefined)
        for (const path of batch.files) selected.add(path);
      observations.push(
        ...(await lintBatchObservations(prepared, group, batch, run)),
      );
    }
  }
  const files = await observedSourceFiles(prepared, observations, signal);
  return {
    observations: Object.freeze(observations.sort(compareObservations)),
    files,
  };
}
