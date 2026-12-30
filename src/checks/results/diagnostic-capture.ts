import { defined } from "../../shared/defined.js";
import { SOURCE_BEARING_MESSAGES } from "../../core/catalog/check-definitions.js";
import type { Observation } from "../../core/findings/types.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { LIMITS } from "../../shared/settings/limits.js";
import { fingerprintObservation } from "../../core/findings/attribution/fingerprint.js";
import type {
  CheckObservationSet,
  CheckRunContext,
} from "../contract/adapter.js";
import type { DiagnosticDetail } from "./diagnostic-details.js";
import { capturedSourceRegistry } from "../../core/project/source-capture.js";
import { captureSnapshotRegistry } from "../../core/project/capture-snapshot-registry.js";
import { readContainedFile } from "../../core/project/read-contained-file.js";
import {
  type PendingDetail,
  reviewDiagnosticDetail,
} from "./diagnostic-review.js";

interface DetailScope {
  items: PendingDetail[];
  targetRoot: string;
  proseBytes: number;
  sourceBytes: number;
  sources: Set<string>;
}

const pending = new AsyncLocalStorage<DetailScope>();

const canonicalRoot = (root: string) => {
  try {
    return realpathSync(root);
  } catch {
    return resolve(root);
  }
};

/** Raw upstream prose lives only inside a bounded collect scope, never in observations. */
export function recordDiagnosticDetail(
  observation: Observation,
  original: string,
  root: string,
  source?: string,
): void {
  const scope = pending.getStore();
  if (!scope || canonicalRoot(root) !== scope.targetRoot) return;
  const list = scope.items;
  if (
    !SOURCE_BEARING_MESSAGES.has(observation.check) ||
    list.length >= 256 ||
    original.length > 16384 ||
    (source?.length ?? 0) > LIMITS.diagnosticDetails.proseBytes
  )
    return;
  if (
    scope.proseBytes + original.length * 2 >
    LIMITS.diagnosticDetails.proseBytes
  )
    return;
  if (source !== undefined && !scope.sources.has(source)) {
    if (
      scope.sourceBytes + source.length * 2 >
      LIMITS.diagnosticDetails.sourceBytes
    )
      return;
    scope.sources.add(source);
    scope.sourceBytes += source.length * 2;
  }
  scope.proseBytes += original.length * 2;
  list.push({
    observation,
    original,
    root,
    ...defined({ source }),
  });
}

/** Reads files an analyzer did not supply, once each and within the budget. */
class FallbackSources {
  private readonly reads = new Map<string, Promise<string | undefined>>();
  private bytes = 0;

  constructor(
    private readonly targetDir: string,
    private readonly scope: DetailScope,
  ) {}

  read(file: string): Promise<string | undefined> {
    let read = this.reads.get(file);
    if (!read) {
      read = this.load(file);
      this.reads.set(file, read);
    }
    return read;
  }

  private async load(file: string): Promise<string | undefined> {
    try {
      const registry =
        capturedSourceRegistry(this.targetDir, [file]) ??
        (await captureSnapshotRegistry(this.targetDir, [file]));
      const text = await readContainedFile(registry, file, {
        maxBytes: LIMITS.diagnosticDetails.proseBytes,
      });
      if (
        text.length > LIMITS.diagnosticDetails.proseBytes ||
        this.bytes + text.length * 2 + this.scope.sourceBytes >
          LIMITS.diagnosticDetails.sourceBytes
      )
        return undefined;
      this.bytes += text.length * 2;
      return text;
    } catch {
      return undefined;
    }
  }
}

async function reviewPending(
  context: CheckRunContext,
  set: CheckObservationSet,
  scope: DetailScope,
): Promise<DiagnosticDetail[]> {
  const target = new Map(
    set.targetObservations.map((observation) => [
      fingerprintObservation(observation),
      observation,
    ]),
  );
  const sources = new FallbackSources(context.snapshots.targetDir, scope);
  const secretCache = new Map<string, Promise<readonly string[]>>();
  const details: DiagnosticDetail[] = [];
  let bytes = 0;
  for (const item of scope.items) {
    const observation = target.get(fingerprintObservation(item.observation));
    if (!observation) continue;
    context.signal.throwIfAborted();
    const file = observation.location?.file;
    const source =
      item.source ??
      (file === undefined ? undefined : await sources.read(file));
    const detail = await reviewDiagnosticDetail(
      { ...item, observation },
      source,
      secretCache,
    );
    bytes += detail.message.length * 2;
    if (bytes > LIMITS.diagnosticDetails.proseBytes) break;
    details.push(detail);
  }
  return details;
}

export async function captureDiagnosticDetails(
  context: CheckRunContext,
  collect: () => Promise<CheckObservationSet>,
): Promise<CheckObservationSet> {
  // Remote adapters already return reviewed details from their worker scope.
  if (context.config?.reporting?.messages === "source-free") return collect();
  const scope: DetailScope = {
    items: [],
    targetRoot: canonicalRoot(context.snapshots.targetDir),
    proseBytes: 0,
    sourceBytes: 0,
    sources: new Set(),
  };
  return pending.run(scope, async () => {
    try {
      const set = await collect();
      if (
        !SOURCE_BEARING_MESSAGES.has(set.checkId) ||
        set.diagnosticDetails !== undefined
      )
        return set;
      const details = await reviewPending(context, set, scope);
      return details.length === 0
        ? set
        : { ...set, diagnosticDetails: details };
    } finally {
      scope.items.length = 0;
      scope.sources.clear();
    }
  });
}
