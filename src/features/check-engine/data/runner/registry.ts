import type { CheckId } from "../../../../core/catalog/check-ids.js";
import type { CheckAdapter } from "../../../../core/checks/contract/adapter.js";

/** Fixed trusted entries only. No request may supply an import or command. */
export async function loadAnalyzerAdapter(
  checkId: CheckId,
): Promise<CheckAdapter> {
  switch (checkId) {
    case "formatting":
      return (
        await import("../../../formatting/index.js")
      ).loadFormattingAdapter();
    case "lint":
      return (await import("../../../lint/index.js")).loadLintAdapter();
    case "types":
      return (await import("../../../types/index.js")).loadTypesAdapter();
    case "cyclomaticComplexity":
      return (
        await import("../../../complexity/index.js")
      ).loadCyclomaticComplexityAdapter();
    case "readabilityComplexity":
      return (
        await import("../../../complexity/index.js")
      ).loadReadabilityComplexityAdapter();
    case "structuralSecurity":
      return (
        await import("../../../structural-security/index.js")
      ).loadStructuralSecurityAdapter();
    case "secrets":
      return (await import("../../../secrets/index.js")).loadSecretsAdapter();
    case "duplication":
      return (
        await import("../../../duplication/index.js")
      ).loadDuplicationAdapter();
    case "dependencyArchitecture":
      return (
        await import("../../../dependency-architecture/index.js")
      ).loadDependencyArchitectureAdapter();
    case "deadCode":
      return (
        await import("../../../dead-code/index.js")
      ).loadDeadCodeAdapter();
    case "reactCorrectness":
      return (
        await import("../../../react/index.js")
      ).loadReactCorrectnessAdapter();
    case "reactAccessibility":
      return (
        await import("../../../react/index.js")
      ).loadReactAccessibilityAdapter();
    case "vulnerabilities":
      return (
        await import("../../../vulnerabilities/index.js")
      ).loadVulnerabilitiesAdapter();
  }
}
