import { LIMITS } from "../../settings/limits.js";
import { realpathSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { resolve } from "node:path";
import type {
  CheckObservationSet,
  CheckRunContext,
} from "../contract/adapter.js";
import type { Observation, Finding } from "../../findings/types.js";
import { fingerprintObservation } from "../../findings/attribution/fingerprint.js";
import { capturedSourceRegistry } from "../../project/source-capture.js";
import { captureSnapshotRegistry } from "../../project/capture-snapshot-registry.js";
import { managedRuleInventory } from "../../configuration/checks/eslint-rules.js";
import { readContainedFile } from "../../project/read-contained-file.js";
import { SOURCE_BEARING_MESSAGES } from "./diagnostic-messages.js";
export type { DiagnosticRedactionReason } from "../../findings/diagnostic-redaction.js";
import {
  isDiagnosticRedaction,
  type DiagnosticRedactionReason,
} from "../../findings/diagnostic-redaction.js";
export interface DiagnosticDetail {
  readonly findingId: string;
  readonly message: string;
  readonly redaction?: {
    readonly redacted: true;
    readonly reasons: readonly DiagnosticRedactionReason[];
  };
}
interface Pending {
  observation: Observation;
  original: string;
  root: string;
  source?: string;
}
interface DetailScope {
  items: Pending[];
  targetRoot: string;
  proseBytes: number;
  sourceBytes: number;
  sources: Set<string>;
}
const pending = new AsyncLocalStorage<DetailScope>();
const sessions = new AsyncLocalStorage<
  Map<string, DiagnosticDetail & { sourceFreeMessage: string }>
>();
const canonicalRoot = (root: string) => {
  try {
    return realpathSync(root);
  } catch {
    return resolve(root);
  }
};
const managed: ReadonlySet<string> = SOURCE_BEARING_MESSAGES;
const safeText = (s: string) =>
  s
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, LIMITS.diagnosticDetails.messageLength)
    .trimEnd();

/** Raw upstream prose lives only inside a bounded collect scope, never in observations. */
export function recordDiagnosticDetail(
  observation: Observation,
  original: string,
  root: string,
  source?: string,
): void {
  const scope = pending.getStore();
  if (!scope || canonicalRoot(root) !== scope.targetRoot) return;
  const list = scope.items;
  if (
    !managed.has(observation.check) ||
    list.length >= 256 ||
    original.length > 16384 ||
    (source?.length ?? 0) > LIMITS.diagnosticDetails.proseBytes
  )
    return;
  if (
    scope.proseBytes + original.length * 2 >
    LIMITS.diagnosticDetails.proseBytes
  )
    return;
  if (source !== undefined && !scope.sources.has(source)) {
    if (
      scope.sourceBytes + source.length * 2 >
      LIMITS.diagnosticDetails.sourceBytes
    )
      return;
    scope.sources.add(source);
    scope.sourceBytes += source.length * 2;
  }
  scope.proseBytes += original.length * 2;
  list.push({
    observation,
    original,
    root,
    ...(source === undefined ? {} : { source }),
  });
}
function key(observation: Observation) {
  return fingerprintObservation(observation);
}
const WITHHELD_EXPLANATIONS: Readonly<Record<string, string>> = Object.freeze({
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
      observation.message.replaceAll("[source]", "[redacted detail]"),
    redaction: { redacted: true, reasons: [reason] },
  };
}
function withheldForContext(observation: Observation): DiagnosticDetail {
  return withheld(
    observation,
    supportsContextualRule(observation.rule)
      ? "context-unavailable"
      : "unsupported-template",
  );
}
// Only reviewed built-in vocabulary is interpolated into package-owned templates.
// Exact equality rejects arbitrary custom forbid/alternative options and controls.
function reviewedReactEntityMessage(message: string): string | undefined {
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
function supported(rule: string, message: string): boolean {
  return CONTEXTUAL_TEMPLATES.get(rule)?.(message) === true;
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

async function reviewed(
  item: Pending,
  source: string | undefined,
  secretCache: Map<string, Promise<readonly string[]>>,
): Promise<DiagnosticDetail> {
  const { observation, original } = item;
  if (original === observation.message)
    return {
      findingId: fingerprintObservation(observation),
      message: observation.message,
    };
  if (
    observation.rule === "@typescript-eslint/no-redundant-type-constituents"
  ) {
    const match =
      /^.+ is overridden by (string|number|boolean|bigint|symbol|unknown|any) in this union type\.$/u.exec(
        original,
      );
    if (match)
      return {
        findingId: fingerprintObservation(observation),
        message: `A union constituent is overridden by ${match[1]}.`,
        redaction: { redacted: true, reasons: ["unsupported-template"] },
      };
  }
  if (!supported(observation.rule, original))
    return withheld(observation, "unsupported-template");
  // Pure upstream function-category vocabulary does not require source access.
  if (
    observation.rule === "@typescript-eslint/require-await" &&
    /^Async (?:arrow function|function|method|generator function) has no 'await' expression\.$/u.test(
      original,
    )
  )
    return {
      findingId: fingerprintObservation(observation),
      message: original,
    };
  if (observation.rule === "react/no-unescaped-entities")
    return {
      findingId: fingerprintObservation(observation),
      message: reviewedReactEntityMessage(original)!,
    };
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
  let moduleRedacted = false;
  const rendered = original.replace(/'([^']+)'/gu, (quoted, value: string) => {
    if (
      /(?:[A-Za-z]:[\\/]|https?:\/\/|postgres(?:ql)?:\/\/|file:\/\/|^"\/|^"\\\\|^\/|^\\\\)/u.test(
        value,
      )
    ) {
      moduleRedacted = true;
      return "'[redacted module]'";
    }
    return quoted;
  });
  const review = await redactSecretValues(
    {
      observation,
      original,
      source,
      secretCache,
    },
    rendered,
  );
  if ("withheld" in review) return review.withheld;
  return {
    findingId: fingerprintObservation(observation),
    message: safeText(review.rendered),
    ...(moduleRedacted || review.redacted
      ? {
          redaction: {
            redacted: true as const,
            reasons: ["sensitive-value" as const],
          },
        }
      : {}),
  };
}

export async function captureDiagnosticDetails(
  context: CheckRunContext,
  collect: () => Promise<CheckObservationSet>,
): Promise<CheckObservationSet> {
  // Remote adapters already return reviewed details from their worker scope.
  if (context.config?.reporting?.diagnosticMessages === "source-free")
    return collect();
  const list: Pending[] = [];
  const scope: DetailScope = {
    items: list,
    targetRoot: canonicalRoot(context.snapshots.targetDir),
    proseBytes: 0,
    sourceBytes: 0,
    sources: new Set(),
  };
  return pending.run(scope, async () => {
    try {
      const set = await collect();
      if (!managed.has(set.checkId) || set.diagnosticDetails !== undefined)
        return set;
      const target = new Map(set.targetObservations.map((o) => [key(o), o]));
      const sourceCache = new Map<string, Promise<string | undefined>>();
      const details: DiagnosticDetail[] = [];
      const secretCache = new Map<string, Promise<readonly string[]>>();
      let bytes = 0;
      let fallbackSourceBytes = 0;
      for (const item of list) {
        const observation = target.get(key(item.observation));
        if (!observation) continue;
        context.signal.throwIfAborted();
        let source = item.source;
        const file = observation.location?.file;
        if (source === undefined && file !== undefined) {
          let read = sourceCache.get(file);
          if (!read) {
            read = (async () => {
              try {
                const registry =
                  capturedSourceRegistry(context.snapshots.targetDir, [file]) ??
                  (await captureSnapshotRegistry(context.snapshots.targetDir, [
                    file,
                  ]));
                const text = await readContainedFile(registry, file, {
                  maxBytes: LIMITS.diagnosticDetails.proseBytes,
                });
                if (
                  text.length > LIMITS.diagnosticDetails.proseBytes ||
                  fallbackSourceBytes + text.length * 2 + scope.sourceBytes >
                    LIMITS.diagnosticDetails.sourceBytes
                )
                  return undefined;
                fallbackSourceBytes += text.length * 2;
                return text;
              } catch {
                return undefined;
              }
            })();
            sourceCache.set(file, read);
          }
          source = await read;
        }
        const detail = await reviewed(
          { ...item, observation },
          source,
          secretCache,
        );
        bytes += detail.message.length * 2;
        if (bytes > LIMITS.diagnosticDetails.proseBytes) break;
        details.push(detail);
      }
      list.length = 0;
      return details.length === 0
        ? set
        : { ...set, diagnosticDetails: details };
    } finally {
      list.length = 0;
      scope.sources.clear();
    }
  });
}
export function sanitizeDiagnosticDetails(
  value: unknown,
): readonly DiagnosticDetail[] {
  if (!Array.isArray(value) || value.length > 256)
    throw new TypeError("Invalid diagnostic details");
  let bytes = 0;
  return value.map((v: Record<string, unknown>) => {
    if (
      !v ||
      typeof v.findingId !== "string" ||
      !/^[a-f0-9]{64}$/u.test(v.findingId) ||
      typeof v.message !== "string" ||
      v.message.length > LIMITS.diagnosticDetails.messageLength ||
      safeText(v.message) !== v.message
    )
      throw new TypeError("Invalid diagnostic detail");
    bytes += v.message.length * 2;
    if (bytes > LIMITS.diagnosticDetails.proseBytes)
      throw new TypeError("Diagnostic detail budget exceeded");
    let redaction: DiagnosticDetail["redaction"];
    const redactionValue: unknown = v.redaction;
    if (redactionValue !== undefined) {
      if (!isDiagnosticRedaction(redactionValue))
        throw new TypeError("Invalid diagnostic redaction");
      redaction = {
        redacted: true,
        reasons: [...redactionValue.reasons],
      };
    }
    return {
      findingId: v.findingId,
      message: v.message,
      ...(redaction ? { redaction } : {}),
    };
  });
}
export function retainDiagnosticDetails(set: CheckObservationSet): void {
  const store = sessions.getStore();
  if (!store || !managed.has(set.checkId)) return;
  const targets = new Map(
    set.targetObservations.map((observation) => [
      fingerprintObservation(observation),
      observation,
    ]),
  );
  for (const [id, observation] of targets)
    if (store.size < LIMITS.diagnosticDetails.entries)
      store.set(id, {
        ...(observation.message.includes("[source]") ||
        WITHHELD_EXPLANATIONS[observation.rule] !== undefined
          ? withheldForContext(observation)
          : { findingId: id, message: observation.message }),
        sourceFreeMessage: observation.message,
      });
  for (const detail of sanitizeDiagnosticDetails(set.diagnosticDetails ?? [])) {
    const observation = targets.get(detail.findingId);
    if (observation && store.has(detail.findingId))
      store.set(detail.findingId, {
        ...detail,
        sourceFreeMessage: observation.message,
      });
  }
}
export function withDiagnosticDetailSession<T>(
  callback: () => Promise<T>,
): Promise<T> {
  return sessions.run(new Map(), async () => {
    try {
      return await callback();
    } finally {
      sessions.getStore()?.clear();
    }
  });
}
export function applyDiagnosticDetails<
  T extends {
    checks: readonly { findings: readonly Finding[] }[];
    summary: { findings: readonly Finding[] };
  },
>(report: T, policy: "contextual" | "source-free"): T {
  const store = sessions.getStore();
  const render = (finding: Finding): Finding => {
    if (!managed.has(finding.check)) return finding;
    const detail = store?.get(finding.id);
    // Project ESLint never registers in this managed-only store.
    if (!detail) return finding;
    if (policy === "source-free")
      return {
        ...finding,
        message: detail.sourceFreeMessage,
        ...(detail.sourceFreeMessage.includes("[source]")
          ? {
              messageRedaction: {
                redacted: true as const,
                reasons: ["source-free-policy" as const],
              },
            }
          : {}),
      };
    return {
      ...finding,
      message: detail.message,
      ...(detail.redaction ? { messageRedaction: detail.redaction } : {}),
    };
  };
  return {
    ...report,
    checks: report.checks.map((c) => ({
      ...c,
      findings: c.findings.map(render),
    })),
    summary: {
      ...report.summary,
      findings: report.summary.findings.map(render),
    },
  };
}

export const hasDiagnosticDetailSession = () =>
  sessions.getStore() !== undefined;

function supportsContextualRule(rule: string): boolean {
  return (
    CONTEXTUAL_TEMPLATES.has(rule) ||
    rule === "@typescript-eslint/no-redundant-type-constituents"
  );
}
export function needsContextualDiagnosticDetails(
  set: CheckObservationSet,
  allowPaired = true,
): boolean {
  const needsDetail = (o: Observation) =>
    supportsContextualRule(o.rule) && o.message.includes("[source]");
  if (!set.targetObservations.some(needsDetail)) return false;
  if (!allowPaired || !["types", "lint"].includes(set.checkId)) return true;
  const key = (o: Observation): string | undefined =>
    o.comparisonIdentity === undefined
      ? undefined
      : JSON.stringify([o.check, o.rule, o.comparisonIdentity]);
  const counts = (items: readonly Observation[]) => {
    const result = new Map<string, number>();
    for (const item of items) {
      const identity = key(item);
      if (identity !== undefined)
        result.set(identity, (result.get(identity) ?? 0) + 1);
    }
    return result;
  };
  const baseline = counts(set.baselineObservations);
  const target = counts(set.targetObservations);
  return set.targetObservations.some((o) => {
    if (!needsDetail(o)) return false;
    const identity = key(o);
    return (
      identity === undefined ||
      (target.get(identity) ?? 0) > (baseline.get(identity) ?? 0)
    );
  });
}
