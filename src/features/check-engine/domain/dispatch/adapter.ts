import { defined } from "../../../../shared/defined.js";
import { displayLabel } from "../../../../shared/display-text.js";
import type { CheckAdapter } from "../../../../core/checks/contract/adapter.js";
import { isCanonicalText } from "../../../../shared/canonical-text.js";

/** An adapter whose members can no longer change between two reads. */
export type AdapterSnapshot = Readonly<CheckAdapter>;

type AdapterSnapshotResult =
  | Readonly<{ valid: true; adapter: AdapterSnapshot }>
  | Readonly<{ valid: false; id: string }>;

/** The method each output contract runs. */
const RUN_METHODS = {
  observations: "collect",
  "attributed-result": "check",
} as const satisfies Record<CheckAdapter["output"], string>;

function adapterId(value: unknown): string {
  if (!isCanonicalText(value)) {
    throw new TypeError("Adapter returned an invalid check id");
  }
  return displayLabel(value, "adapter check id");
}

function requireFunction(value: unknown, name: string): void {
  if (typeof value !== "function")
    throw new TypeError(`Adapter returned an invalid ${name} function`);
}

/** Reads each member once, and rejects an adapter that breaks its contract. */
function readAdapter(id: string, raw: CheckAdapter): AdapterSnapshot {
  const { output, inspect, planFixes, language } = raw;
  if (!Object.hasOwn(RUN_METHODS, output))
    throw new TypeError("Adapter returned an invalid output contract");
  const method = RUN_METHODS[output];
  const run = (raw as unknown as Record<string, unknown>)[method];
  requireFunction(inspect, "inspect");
  requireFunction(run, method);
  if (planFixes !== undefined) requireFunction(planFixes, "planFixes");
  return Object.freeze({
    id,
    output,
    inspect,
    [method]: run,
    ...defined({ planFixes }),
    ...(language === "python" ? { language } : {}),
  }) as AdapterSnapshot;
}

export function snapshotAdapter(raw: CheckAdapter): AdapterSnapshotResult {
  let id = "unknown";
  try {
    id = adapterId(raw.id);
    return Object.freeze({ valid: true, adapter: readAdapter(id, raw) });
  } catch {
    return Object.freeze({ valid: false, id });
  }
}
