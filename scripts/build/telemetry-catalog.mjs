import * as ts from "typescript";
import { creator } from "@secretlint/secretlint-rule-preset-recommend";
import {
  managedRule,
  managedRuleIds,
} from "../../dist/core/configuration/checks/eslint-rules.js";
import { structuralRules } from "../../dist/features/structural-security/domain/rules.js";
import { DEPENDENCY_RULE_NAMES } from "../../dist/features/dependency-architecture/domain/rules.js";

import { compareText } from "../shared/compare-text.mjs";

const MAX_LABEL_BYTES = 96;

function catalogLabel(description) {
  let label = String(description)
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\{\d+\}/g, "…")
    .replace(/\s+/g, " ")
    .trim();
  while (Buffer.byteLength(label) > MAX_LABEL_BYTES)
    label = Array.from(label).slice(0, -1).join("");
  return label;
}

function addLintRules(add) {
  for (const check of ["lint", "reactCorrectness", "reactAccessibility"]) {
    for (const id of managedRuleIds(check))
      add(check, id, managedRule(check, id).meta?.docs?.description ?? id);
    add(check, "eslint/parsing-error", "Source could not be parsed");
    add(check, "eslint/unknown", "Unclassified bundled lint diagnostic");
  }
}

function addCompilerDiagnostics(add) {
  for (const diagnostic of Object.values(ts.Diagnostics)) {
    if (Number.isSafeInteger(diagnostic.code))
      add("types", `typescript/TS${diagnostic.code}`, diagnostic.message);
  }
}

function addProjectRules(add) {
  for (const rule of structuralRules)
    add("structuralSecurity", rule.id, rule.message);
  for (const id of Object.values(DEPENDENCY_RULE_NAMES))
    add("dependencyArchitecture", id);
  for (const id of [
    "files",
    "dependencies",
    "devDependencies",
    "unlisted",
    "unresolved",
    "exports",
    "types",
    "nsExports",
    "nsTypes",
    "duplicates",
  ])
    add("deadCode", id, `Unused/dependency analysis: ${id}`);
}

function addSecretRules(add) {
  for (const entry of Object.values(creator.rules)) {
    const rule = entry.rule ?? entry;
    if (rule.meta?.id)
      add("secrets", rule.meta.id, `Potential secret: ${rule.meta.id}`);
  }
}

function addSingleRuleChecks(add) {
  add("formatting", "prettier", "Formatting differs from configured style");
  add(
    "cyclomaticComplexity",
    "cyclomatic-complexity",
    "Cyclomatic complexity exceeds its limit",
  );
  add(
    "readabilityComplexity",
    "readability-complexity",
    "Readability complexity exceeds its limit",
  );
  add("duplication", "duplicate-fragment", "Duplicated code fragment");
}

function sortedEntries(record) {
  return Object.entries(record).sort(([left], [right]) =>
    compareText(left, right),
  );
}

/** The source of the generated module that names every rule Swarm can report. */
export function telemetryCatalogModule() {
  const catalog = {};
  const add = (check, rule, description = rule) => {
    if (!/^[\x21-\x7e]{1,128}$/.test(rule))
      throw Error("Invalid package-owned rule ID");
    (catalog[check] ??= {})[rule] = catalogLabel(description) || rule;
  };
  addLintRules(add);
  addCompilerDiagnostics(add);
  addProjectRules(add);
  addSecretRules(add);
  addSingleRuleChecks(add);
  const sorted = Object.fromEntries(
    sortedEntries(catalog).map(([check, rules]) => [
      check,
      Object.fromEntries(sortedEntries(rules)),
    ]),
  );
  return (
    "// Generated from bundled analyzer metadata; run telemetry:catalog:generate after build.\nexport const findingCatalog: Readonly<Record<string, Readonly<Record<string, string>>>> = " +
    JSON.stringify(sorted, null, 2) +
    ";\n"
  );
}
