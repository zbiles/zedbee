import type { CheckId } from "#src/core/catalog/check-ids.js";
import type { CheckAdapter } from "#src/core/checks/contract/adapter.js";

/** Fixed trusted entries only. No request may supply an import or command. */
export async function loadAnalyzerAdapter(
  checkId: CheckId,
): Promise<CheckAdapter> {
  switch (checkId) {
    case "formatting":
      return (
        await import("#src/features/formatting/index.js")
      ).loadFormattingAdapter();
    case "lint":
      return (await import("#src/features/lint/index.js")).loadLintAdapter();
    case "types":
      return (await import("#src/features/types/index.js")).loadTypesAdapter();
    case "cyclomaticComplexity":
      return (
        await import("#src/features/complexity/index.js")
      ).loadCyclomaticComplexityAdapter();
    case "readabilityComplexity":
      return (
        await import("#src/features/complexity/index.js")
      ).loadReadabilityComplexityAdapter();
    case "structuralSecurity":
      return (
        await import("#src/features/structural-security/index.js")
      ).loadStructuralSecurityAdapter();
    case "secrets":
      return (
        await import("#src/features/secrets/index.js")
      ).loadSecretsAdapter();
    case "duplication":
      return (
        await import("#src/features/duplication/index.js")
      ).loadDuplicationAdapter();
    case "dependencyArchitecture":
      return (
        await import("#src/features/dependency-architecture/index.js")
      ).loadDependencyArchitectureAdapter();
    case "deadCode":
      return (
        await import("#src/features/dead-code/index.js")
      ).loadDeadCodeAdapter();
    case "reactCorrectness":
      return (
        await import("#src/features/react/index.js")
      ).loadReactCorrectnessAdapter();
    case "reactAccessibility":
      return (
        await import("#src/features/react/index.js")
      ).loadReactAccessibilityAdapter();
    case "vulnerabilities":
      return (
        await import("#src/features/vulnerabilities/index.js")
      ).loadVulnerabilitiesAdapter();
  }
}
