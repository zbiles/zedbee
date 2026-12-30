import { defined } from "../../shared/defined.js";
import {
  PYTHON_TARGET_ID,
  PYTHON_CHECKS,
} from "../../checks/python/adapters.js";
import { executionClassFor } from "../../checks/contract/applicability.js";
import type { CheckId } from "../../configuration/schema.js";
import type { ResolvedConfig } from "../../configuration/resolved-config.js";
import { describeConfiguration } from "./configuration-description.js";
import {
  type SelectedAnalyzers,
  describeEngine,
  describeEffectiveFormattingEngines,
} from "./engines.js";
import type { CheckDescription } from "../../checks/contract/description.js";
import { CATALOG } from "./catalog.js";
import type { FormattingEngines } from "./engines.js";
import type { SelectedCheckApplicability } from "./inspection.js";

/** What describing each check needs. */
export interface ChecksDescriptionContext {
  readonly config: ResolvedConfig;
  readonly applicability: SelectedCheckApplicability;
  /** Installed package versions already read, by package name. */
  readonly engineVersions: Map<string, string>;
  readonly formatting: FormattingEngines;
  readonly lintUsesProject: boolean;
}

function describeLimitation(
  id: CheckId,
  selected: SelectedAnalyzers,
  { formatting, lintUsesProject }: ChecksDescriptionContext,
): string {
  const { limitation } = CATALOG[id];
  if (id === "lint" && lintUsesProject)
    return "Uses project ESLint configuration in selected workspaces under explicit trust; other workspaces retain managed rules. Project-rule automatic fixes are unavailable.";
  if (id !== "formatting") return limitation;
  if (selected.python)
    return `${formatting.usesProject && selected.native ? "Uses the project's installed Prettier, native configuration, and plugins under explicit trust. " : ""}${limitation} Python formatting fixes are not available through zedbee fix.`;
  if (formatting.discoveryFailed)
    return "Project Prettier setup could not be inspected. Check workspace manifests and file permissions.";
  if (formatting.usesProject)
    return "Uses the project's installed Prettier, native configuration, and plugins under explicit trust.";
  return limitation;
}

export function describeCheck(
  id: CheckId,
  context: ChecksDescriptionContext,
): CheckDescription {
  const { config, applicability, formatting } = context;
  const runtime = applicability.get(id) ?? {
    applicable: false,
    targets: [],
    executionClass: executionClassFor(id),
    reason: "Check applicability was not reported.",
  };
  const policy = config.checks[id];
  const selected: SelectedAnalyzers = {
    python:
      runtime.targets.includes(PYTHON_TARGET_ID) &&
      PYTHON_CHECKS.some((check) => check === id),
    native: runtime.targets.some((target) => target !== PYTHON_TARGET_ID),
  };
  return Object.freeze({
    id,
    description: selected.python
      ? `${CATALOG[id].description} Also checks selected Python files.`
      : CATALOG[id].description,
    severity: policy.severity,
    timing: policy.when,
    applicability:
      runtime.incomplete || runtime.uncoveredPaths?.length
        ? "incomplete"
        : runtime.applicable
          ? "applicable"
          : "not-applicable",
    ...(runtime.uncoveredPaths?.length
      ? { uncoveredPaths: Object.freeze([...runtime.uncoveredPaths]) }
      : {}),
    ...(runtime.unownedPaths?.length
      ? { unownedPaths: Object.freeze([...runtime.unownedPaths]) }
      : {}),
    targets: Object.freeze([...runtime.targets]),
    executionClass: runtime.executionClass,
    network:
      executionClassFor(id) === "network"
        ? "online-package-metadata-only"
        : "none",
    engine: describeEngine(id, selected, context),
    ...(id === "formatting"
      ? {
          effectiveEngines: describeEffectiveFormattingEngines(
            selected,
            formatting.effective,
          ),
        }
      : {}),
    limitation: describeLimitation(id, selected, context),
    ...(CATALOG[id].automaticFix === undefined ||
    (selected.python && !selected.native)
      ? {}
      : { automaticFix: CATALOG[id].automaticFix }),
    configuration: describeConfiguration(id, config),
    ...defined({ reason: runtime.reason }),
  });
}
