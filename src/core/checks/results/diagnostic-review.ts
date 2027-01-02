import type { Observation } from "#src/core/findings/types.js";
import {
  type DiagnosticRedactionReason,
  SOURCE_PLACEHOLDER,
} from "#src/core/findings/diagnostic-redaction.js";
import {
  fillReviewedTemplate,
  HIDDEN_VALUE,
} from "./reviewed-substitutions.js";
import {
  type DiagnosticDetail,
  safeText,
} from "../contract/diagnostic-details.js";
import { fingerprintObservation } from "#src/core/findings/attribution/fingerprint.js";
import {
  reviewedReactEntityMessage,
  matchesContextualTemplate,
} from "./diagnostic-templates.js";

/** Raw analyzer prose waiting for review, with its source when supplied. */
export interface PendingDetail {
  observation: Observation;
  original: string;
  root: string;
  source?: string;
}

export const WITHHELD_EXPLANATIONS: Readonly<Record<string, string>> =
  Object.freeze({
    "react/prop-types": "A component prop is missing validation.",
    "react-hooks/set-state-in-effect":
      "Calling setState synchronously within an effect can trigger cascading renders.",
    "jsx-a11y/no-autofocus":
      "The autoFocus prop should not be used, as it can reduce usability and accessibility for users.",
    "@typescript-eslint/no-redundant-type-constituents":
      "A type constituent is redundant in a union or intersection.",
  });

function withheld(
  observation: Observation,
  reason: DiagnosticRedactionReason,
): DiagnosticDetail {
  return {
    findingId: fingerprintObservation(observation),
    message:
      WITHHELD_EXPLANATIONS[observation.rule] ??
      observation.message.replaceAll(SOURCE_PLACEHOLDER, "[redacted detail]"),
    redaction: { redacted: true, reasons: [reason] },
  };
}

export function withheldForContext(observation: Observation): DiagnosticDetail {
  return withheld(
    observation,
    observation.message.includes(SOURCE_PLACEHOLDER)
      ? "context-unavailable"
      : "unsupported-template",
  );
}

interface SecretReviewContext {
  readonly observation: Observation;
  readonly original: string;
  readonly source: string;
  readonly secretCache: Map<string, Promise<readonly string[]>>;
}

type SecretReviewResult =
  | { readonly rendered: string; readonly redacted: boolean }
  | { readonly withheld: DiagnosticDetail };

async function redactSecretValues(
  context: SecretReviewContext,
  rendered: string,
): Promise<SecretReviewResult> {
  const { observation, original, source, secretCache } = context;
  const file = observation.location?.file;
  try {
    const { detectDiagnosticSecrets, diagnosticCredentialValues } =
      await import("./diagnostic-secret-review.js");
    const secretKey = (file ?? "") + "\0" + source;
    let values = secretCache.get(secretKey);
    if (values === undefined) {
      values = (async () => {
        const messages = await detectDiagnosticSecrets(
          source,
          file ?? "diagnostic.ts",
        );
        const found = messages.flatMap((range) =>
          range ? [source.slice(range[0], range[1])] : [],
        );
        // Context-only credentials may not have an independently recognizable token shape.
        found.push(...diagnosticCredentialValues(source));
        return found.filter((value) => value.length > 0);
      })();
      secretCache.set(secretKey, values);
    }
    const candidates: string[] = [];
    candidates.push(...(await values));
    const direct = await detectDiagnosticSecrets(original, "diagnostic.txt");
    for (const range of direct) {
      if (!range) return { withheld: withheld(observation, "sensitive-value") };
      const value = original.slice(range[0], range[1]);
      if (!value) return { withheld: withheld(observation, "sensitive-value") };
      candidates.push(value);
    }
    let redacted = false;
    for (const value of candidates.sort((a, b) => b.length - a.length)) {
      if (rendered.includes(value)) {
        rendered = rendered.replaceAll(value, "[redacted value]");
        redacted = true;
      }
    }
    return { rendered, redacted };
  } catch {
    return { withheld: withheldForContext(observation) };
  }
}

function unredacted(
  observation: Observation,
  message: string,
): DiagnosticDetail {
  return { findingId: fingerprintObservation(observation), message };
}

/** Reviews messages that can be decided without reading any source. */
function reviewWithoutSource({
  observation,
  original,
}: PendingDetail): DiagnosticDetail | undefined {
  if (original === observation.message)
    return unredacted(observation, observation.message);
  if (
    observation.rule === "@typescript-eslint/no-redundant-type-constituents"
  ) {
    const match =
      /^.+ is overridden by (string|number|boolean|bigint|symbol|unknown|any) in this union type\.$/u.exec(
        original,
      );
    if (match)
      return {
        ...unredacted(
          observation,
          `A union constituent is overridden by ${match[1]}.`,
        ),
        redaction: { redacted: true, reasons: ["unsupported-template"] },
      };
  }
  if (!matchesContextualTemplate(observation.rule, original)) return undefined;
  // Pure upstream function-category vocabulary does not require source access.
  if (
    observation.rule === "@typescript-eslint/require-await" &&
    /^Async (?:arrow function|function|method|generator function) has no 'await' expression\.$/u.test(
      original,
    )
  )
    return unredacted(observation, original);
  if (observation.rule === "react/no-unescaped-entities")
    return unredacted(observation, reviewedReactEntityMessage(original)!);
  return undefined;
}

/** Hides quoted module specifiers that are absolute paths or URLs. */
function redactModuleSpecifiers(original: string): {
  readonly rendered: string;
  readonly redacted: boolean;
} {
  let redacted = false;
  const rendered = original.replace(/'([^']+)'/gu, (quoted, value: string) => {
    if (
      /(?:[A-Za-z]:[\\/]|https?:\/\/|postgres(?:ql)?:\/\/|file:\/\/|^"\/|^"\\\\|^\/|^\\\\)/u.test(
        value,
      )
    ) {
      redacted = true;
      return "'[redacted module]'";
    }
    return quoted;
  });
  return { rendered, redacted };
}

export async function reviewDiagnosticDetail(
  item: PendingDetail,
  source: string | undefined,
  secretCache: Map<string, Promise<readonly string[]>>,
): Promise<DiagnosticDetail> {
  const decided = reviewWithoutSource(item);
  if (decided !== undefined) return decided;
  const { observation, original } = item;
  const reviewed = matchesContextualTemplate(observation.rule, original)
    ? original
    : fillReviewedTemplate(observation.message, original);
  if (reviewed === undefined)
    return withheld(observation, "unsupported-template");
  if (source === undefined) return withheldForContext(observation);
  // JSX import source can come from configuration or a declaration outside this
  // diagnostic's captured file. Do not treat an arbitrary runtime name as proven.
  if (
    observation.rule === "typescript/TS2875" &&
    !/^This JSX tag requires the module path 'react\/jsx(?:-dev)?-runtime'/u.test(
      original,
    )
  )
    return withheldForContext(observation);
  const modules = redactModuleSpecifiers(reviewed);
  const review = await redactSecretValues(
    { observation, original, source, secretCache },
    modules.rendered,
  );
  if ("withheld" in review) return review.withheld;
  const reasons: DiagnosticRedactionReason[] = [];
  if (modules.redacted || review.redacted) reasons.push("sensitive-value");
  if (reviewed.includes(HIDDEN_VALUE)) reasons.push("unsupported-template");
  return {
    ...unredacted(observation, safeText(review.rendered)),
    ...(reasons.length > 0 ? { redaction: { redacted: true, reasons } } : {}),
  };
}
