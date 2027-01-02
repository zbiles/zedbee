import { usesProjectEngine } from "#src/core/configuration/project-engine.js";
import { checkDefinition } from "#src/core/catalog/check-definitions.js";
import { isConfigurableRuleCheckId } from "#src/core/configuration/settings-registry.js";
import type { ResolvedCheckPolicy } from "#src/core/configuration/resolved-config.js";
import { type CheckId, isCheckId } from "#src/core/catalog/check-ids.js";
import type { CheckResult, Finding } from "#src/core/findings/types.js";
import { sanitizeCheckResult } from "./sanitize-result.js";
import type { FilePolicyResolver } from "#src/core/configuration/file-policy.js";

function applySeverity(
  finding: Finding,
  policy: ResolvedCheckPolicy,
): Finding | undefined {
  const ruleOwned = isConfigurableRuleCheckId(finding.check);
  const configured =
    ruleOwned && "rules" in policy ? policy.rules?.[finding.rule] : undefined;
  const level = Array.isArray(configured) ? configured[0] : configured;
  if (level === "off" || level === 0) return undefined;
  if (ruleOwned && usesProjectEngine(policy))
    return {
      ...finding,
      severity: policy.severity === "warn" ? "warning" : finding.severity,
    };
  return {
    ...finding,
    severity:
      policy.severity === "warn" || level === "warn" || level === 1
        ? "warning"
        : "error",
  };
}

function filePolicyFor(
  policy: Readonly<ResolvedCheckPolicy>,
  checkId: CheckId,
  policyForFile: FilePolicyResolver,
  file: string,
): Readonly<ResolvedCheckPolicy> | undefined {
  const excluded =
    (policyForFile.pathExclusionsForFile?.(checkId, file, "target").length ??
      0) > 0;
  if (excluded) return undefined;
  const filePolicy = policyForFile(checkId, file, "target");
  return checkDefinition(checkId)?.metric === "cloned-share" &&
    filePolicy.severity !== "off"
    ? policy
    : filePolicy;
}

function findingPolicyLookup(
  policy: Readonly<ResolvedCheckPolicy>,
  checkId: CheckId | undefined,
  policyForFile: FilePolicyResolver | undefined,
): (file: string | undefined) => Readonly<ResolvedCheckPolicy> | undefined {
  if (policyForFile === undefined || checkId === undefined) return () => policy;
  const byFile = new Map<string, Readonly<ResolvedCheckPolicy> | undefined>();
  return (file) => {
    if (file === undefined) return policy;
    if (!byFile.has(file))
      byFile.set(file, filePolicyFor(policy, checkId, policyForFile, file));
    return byFile.get(file);
  };
}

export function displayResultForPolicy(
  result: CheckResult,
  policy: Readonly<ResolvedCheckPolicy> | null,
  policyForFile?: FilePolicyResolver,
): CheckResult | undefined {
  const sanitizedResult = sanitizeCheckResult(result);
  if (policy === null) return sanitizedResult;
  if (sanitizedResult.status !== "completed") {
    return policy.severity === "off" ? undefined : sanitizedResult;
  }
  if (policy.severity === "off" && policyForFile === undefined)
    return undefined;
  const checkId = isCheckId(sanitizedResult.checkId)
    ? sanitizedResult.checkId
    : undefined;
  const policyFor = findingPolicyLookup(policy, checkId, policyForFile);
  return {
    ...sanitizedResult,
    findings: sanitizedResult.findings
      .filter((finding) => finding.attribution.staged)
      .flatMap((finding) => {
        const filePolicy = policyFor(finding.location?.file);
        if (filePolicy === undefined || filePolicy.severity === "off")
          return [];
        const applied = applySeverity(finding, filePolicy);
        return applied === undefined ? [] : [applied];
      }),
  };
}
