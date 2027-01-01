import { defined } from "../../../shared/defined.js";
import { PYTHON_TARGET_ID, PYTHON_CHECKS } from "../../python/index.js";
import { executionClassFor } from "../../../core/checks/applicability/inspect-check.js";
import {
  FIXABLE_CHECK_IDS,
  isExactFixCheck,
} from "../../../core/catalog/fixable-checks.js";
import type { ResolvedConfig } from "../../../core/configuration/resolved-config.js";
import type { CheckId } from "../../../core/catalog/check-ids.js";
import { describeConfiguration } from "./configuration-description.js";
import {
  type SelectedAnalyzers,
  describeEngine,
  describeEffectiveFormattingEngines,
} from "./engines.js";
import type { CheckDescription } from "../contract/description.js";
import { CATALOG } from "./catalog.js";
import type { ChecksDescriptionContext } from "./contract.js";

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

/** The command that fixes some of this check's findings in the selected files. */
function describeAutomaticFix(
  id: CheckId,
  selected: SelectedAnalyzers,
  { lintUsesProject }: ChecksDescriptionContext,
): string | undefined {
  const pythonOnly = selected.python && !selected.native;
  const projectRules = lintUsesProject && isExactFixCheck(id);
  return FIXABLE_CHECK_IDS.some((fixable) => fixable === id) &&
    !pythonOnly &&
    !projectRules
    ? `zedbee fix ${id}`
    : undefined;
}

/** Who turned a check off, when no override turns it on for some files. */
function turnedOffReason(
  id: CheckId,
  config: ResolvedConfig,
): string | undefined {
  const enabledSomewhere = [
    config.checks[id],
    ...config.overrides.map(({ checks }) => checks[id]),
  ].some((policy) => (policy?.severity ?? "off") !== "off");
  if (enabledSomewhere) return undefined;
  return config.configurationOrigins[id].severity?.kind === "repository"
    ? "Turned off in the repository settings."
    : `Turned off in the ${config.profile} profile.`;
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
    ...defined({ automaticFix: describeAutomaticFix(id, selected, context) }),
    configuration: describeConfiguration(id, config),
    ...defined({ reason: turnedOffReason(id, config) ?? runtime.reason }),
  });
}
