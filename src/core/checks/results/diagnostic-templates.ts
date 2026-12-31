import type { Observation } from "../../findings/types.js";
import { managedRuleInventory } from "../../configuration/checks/eslint-rules.js";

// Only reviewed built-in vocabulary is interpolated into package-owned templates.
// Exact equality rejects arbitrary custom forbid/alternative options and controls.
export function reviewedReactEntityMessage(
  message: string,
): string | undefined {
  const template = managedRuleInventory("reactCorrectness").get(
    "react/no-unescaped-entities",
  )?.meta?.messages?.unescapedEntityAlts;
  if (typeof template !== "string") return undefined;
  for (const [entity, alternatives] of [
    [">", ["&gt;"]],
    ['"', ["&quot;", "&ldquo;", "&#34;", "&rdquo;"]],
    ["'", ["&apos;", "&lsquo;", "&#39;", "&rsquo;"]],
    ["}", ["&#125;"]],
  ] as const) {
    const reviewed = template
      .replace("{{entity}}", entity)
      .replace("{{alts}}", alternatives.map((alt) => `\`${alt}\``).join(", "));
    if (message === reviewed) return reviewed;
  }
  return undefined;
}

// Only template shapes whose substitutions are names/specifiers are supported.
// Type representations and arbitrary compiler prose can embed source literals.
const CONTEXTUAL_TEMPLATES: ReadonlyMap<string, (message: string) => boolean> =
  new Map<string, (message: string) => boolean>([
    [
      "@typescript-eslint/no-unsafe-return",
      (message) =>
        /^Unsafe return of a value of type (?:`any`|`any\[\]`|`Promise<any>`|error)\.$/u.test(
          message,
        ),
    ],
    [
      "@typescript-eslint/no-unsafe-member-access",
      (message) =>
        /^Unsafe member access \.[A-Za-z_$][\w$]* on (?:an `any` value|a type that cannot be resolved)\.$/u.test(
          message,
        ),
    ],
    [
      "react/prop-types",
      (message) =>
        /^'[^'\r\n]+' is missing in props validation$/u.test(message),
    ],
    [
      "@typescript-eslint/require-await",
      (message) =>
        /^(?:Async (?:arrow function|function(?: '[^']+')?|method(?: '[^']+')?)|(?:Async generator function)) has no 'await' expression\.$/u.test(
          message,
        ),
    ],
    [
      "@typescript-eslint/no-unused-vars",
      (message) =>
        /^'[^'\r\n]+' is (?:defined|assigned a value) but never used(?:\. Allowed unused [^\r\n]+)?\.$/u.test(
          message,
        ),
    ],
    ["no-undef", (message) => /^'[^'\r\n]+' is not defined\.$/u.test(message)],
    [
      "no-unused-vars",
      (message) =>
        /^'[^'\r\n]+' is (?:defined|assigned a value) but never used(?:\. Allowed unused [^\r\n]+)?\.$/u.test(
          message,
        ),
    ],
    [
      "react/no-unknown-property",
      (message) =>
        /^Unknown property '[^'\r\n]+' found(?:, use '[^'\r\n]+' instead)?$/u.test(
          message,
        ),
    ],
    [
      "typescript/TS2305",
      (message) =>
        /^Module '[^'\r\n]+' has no exported member '[^'\r\n]+'\.$/u.test(
          message,
        ),
    ],
    [
      "typescript/TS2875",
      (message) =>
        /^This JSX tag requires the module path '[^'\r\n]+' to exist, but none could be found\./u.test(
          message,
        ),
    ],
    [
      "typescript/TS2307",
      (message) =>
        /^Cannot find module '[^'\r\n]+' or its corresponding type declarations\.$/u.test(
          message,
        ),
    ],
    [
      "typescript/TS2339",
      (message) =>
        /^Property '[A-Za-z_$][\w$]*' does not exist on type '[A-Za-z_$][\w$.]*(?:<[^'"<>]+>)?'\.$/u.test(
          message,
        ),
    ],
    [
      "typescript/TS2551",
      (message) =>
        /^Property '[A-Za-z_$][\w$]*' does not exist on type '[A-Za-z_$][\w$.]*'\. Did you mean '[A-Za-z_$][\w$]*'\?$/u.test(
          message,
        ),
    ],
    [
      "typescript/TS2591",
      (message) =>
        /^Cannot find name '[A-Za-z_$][\w$]*'\. Do you need to install type definitions for node\? Try `npm i --save-dev @types\/node` and then add 'node' to the types field in your tsconfig\.$/u.test(
          message,
        ),
    ],
    [
      "react/no-unescaped-entities",
      (message) => reviewedReactEntityMessage(message) !== undefined,
    ],
    [
      "typescript/TS2304",
      (message) => /^Cannot find name '[^'\r\n]+'\.$/u.test(message),
    ],
  ]);

/**
 * Rules whose stored message is a whole sentence without the name of what it is
 * about. The name is only added to the message a person reads.
 */
const NAMED_SUBJECT_RULES: ReadonlySet<string> = new Set([
  "dependencies",
  "devDependencies",
  "unlisted",
  "unresolved",
  "exports",
  "types",
  "nsExports",
  "nsTypes",
  "duplicates",
  "no-circular",
  "no-unresolved",
  "no-missing-dependency",
  "no-production-to-dev-dependency",
  "no-source-to-test",
]);

const NAMED_SUBJECT = /^[A-Z][^'\r\n]* '[^'\r\n]+'[^'\r\n]*\.$/u;

export function namesItsSubject(rule: string): boolean {
  return NAMED_SUBJECT_RULES.has(rule);
}

/** Matches such a problem with the same one before the change. */
export function namedSubjectKey(observation: Observation): string {
  const { check, rule, identity, comparisonIdentity } = observation;
  return JSON.stringify([check, rule, comparisonIdentity ?? identity]);
}

export function matchesContextualTemplate(
  rule: string,
  message: string,
): boolean {
  return namesItsSubject(rule)
    ? NAMED_SUBJECT.test(message)
    : CONTEXTUAL_TEMPLATES.get(rule)?.(message) === true;
}

export function supportsContextualRule(rule: string): boolean {
  return (
    CONTEXTUAL_TEMPLATES.has(rule) ||
    namesItsSubject(rule) ||
    rule === "@typescript-eslint/no-redundant-type-constituents"
  );
}
