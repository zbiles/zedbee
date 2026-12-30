import parseSpdxExpression from "spdx-expression-parse";
import { compareText } from "../shared/compare-text.mjs";
import { readJson } from "../shared/json-file.mjs";

const policy = readJson(
  new URL("../../licenses/allowed-production-licenses.json", import.meta.url),
);
const allowedLicenses = new Set(policy.allowedLicenses);
const obligationLicenses = new Set(["MPL-2.0", "CC-BY-4.0"]);

function evaluateParsedNode(node) {
  if (node.conjunction === "or") {
    const left = evaluateParsedNode(node.left);
    const right = evaluateParsedNode(node.right);
    if (!left.allowed) return right;
    if (!right.allowed) return left;
    return left.obligations.length <= right.obligations.length ? left : right;
  }

  if (node.conjunction === "and") {
    const left = evaluateParsedNode(node.left);
    if (!left.allowed) return left;
    const right = evaluateParsedNode(node.right);
    if (!right.allowed) return right;
    return {
      allowed: true,
      selected: `(${left.selected} AND ${right.selected})`,
      obligations: [
        ...new Set([...left.obligations, ...right.obligations]),
      ].sort(compareText),
    };
  }

  const expression = `${node.license}${node.plus ? "+" : ""}${
    node.exception ? ` WITH ${node.exception}` : ""
  }`;
  if (!node.plus && !node.exception && allowedLicenses.has(node.license)) {
    return {
      allowed: true,
      selected: node.license,
      obligations: obligationLicenses.has(node.license) ? [node.license] : [],
    };
  }
  return {
    allowed: false,
    reason: `license is not allowlisted: ${expression}`,
  };
}

export function evaluateLicense(license) {
  if (typeof license !== "string" || license.trim() === "") {
    return { allowed: false, reason: "missing license metadata" };
  }

  const expression = license.trim();
  if (/^(?:UNLICENSED|SEE LICENSE IN(?:\s|$))/i.test(expression)) {
    return {
      allowed: false,
      reason: `license metadata is not redistributable: ${expression}`,
    };
  }

  let parsed;
  try {
    parsed = parseSpdxExpression(expression);
  } catch {
    return {
      allowed: false,
      reason: `unparsable SPDX expression: ${expression}`,
    };
  }
  const result = evaluateParsedNode(parsed);
  return result.allowed ? { allowed: true, selected: result.selected } : result;
}

/** The reviewed-obligation licenses that apply once a license is chosen. */
export function licenseObligations(license) {
  if (typeof license !== "string") return [];
  const decision = evaluateParsedNode(parseSpdxExpression(license));
  return decision.allowed ? decision.obligations : [];
}
