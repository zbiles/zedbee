import { LIMITS } from "../../settings/limits.js";
import { CapturedDependencies } from "../cache/captured-dependencies.js";
import type { DependencyCaptureContext } from "../cache/dependency-roots.js";
import { analysisKey, analysisStore } from "../../findings/analysis-reuse.js";
import {} from "../cache/dependency-inputs.js";

const captures = Symbol("compiler dependency captures");
export const compilerPrograms = Symbol("snapshot compiler programs");

function captureKey(context: DependencyCaptureContext): string | undefined {
  return analysisKey({
    repositoryRoot: context.repositoryRoot,
    snapshots: context.snapshots,
  });
}

/** Program hosts retain their capture too. A capture that bypassed admission
 * must not enter the session indirectly through the compiler-program store. */
export function isRetainedCompilerCapture(
  capture: CapturedDependencies,
): boolean {
  const key = captureKey(capture.context);
  return (
    key !== undefined &&
    analysisStore<CapturedDependencies>(captures)?.get(key) === capture
  );
}

/** A reused program keeps this capture as its live host, including lazy reads.
 * Each new collection validates served dependency bytes against a fresh view.
 */
export function captureAnalysisDependencies(
  context: DependencyCaptureContext,
): CapturedDependencies {
  const store = analysisStore<CapturedDependencies>(captures);
  const key = captureKey(context);
  if (store === undefined || key === undefined)
    return new CapturedDependencies(context);
  const previous = store.get(key);
  const manifest = previous?.manifest();
  if (
    previous !== undefined &&
    manifest !== undefined &&
    previous.validate(manifest)
  )
    return previous;
  // Programs close over their capture. Drop those owners before replacing an
  // invalidated capture so stale dependency bytes are not retained indirectly.
  if (previous !== undefined) analysisStore(compilerPrograms)?.clear();
  const capture = new CapturedDependencies(context);
  store.set(
    key,
    capture,
    LIMITS.dependencyInputs.bytes * 2 +
      LIMITS.dependencyInputs.metadataBytes * 2,
  );
  return capture;
}
