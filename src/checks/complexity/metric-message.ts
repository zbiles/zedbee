import type { Linter } from "eslint";

export type ComplexityMetricName =
  "cyclomatic-complexity" | "readability-complexity";

export function parseReadabilityScore(text: string): number | undefined {
  const match = /^zedbee-readability:(\d+)(?::\d+:\d+)?$/u.exec(text);
  return match === null ? undefined : Number(match[1]);
}

export function parseComplexityMetric(
  message: Linter.LintMessage,
): { readonly name: ComplexityMetricName; readonly value: number } | undefined {
  if (message.ruleId === "zedbee/readability-complexity") {
    const value = parseReadabilityScore(message.message);
    return value === undefined
      ? undefined
      : { name: "readability-complexity", value };
  }
  if (message.ruleId === "complexity") {
    const match = /\bcomplexity of (\d+)\b/u.exec(message.message);
    return match === null
      ? undefined
      : { name: "cyclomatic-complexity", value: Number(match[1]) };
  }
  return undefined;
}

/** The decision that contributes most to a metric. */
export interface Hotspot {
  readonly line: number;
  readonly cost: number;
}

function hotspot(match: RegExpExecArray | null): Hotspot | undefined {
  return match === null
    ? undefined
    : { line: Number(match[1]), cost: Number(match[2]) };
}

export function parseCyclomaticHotspot(
  message: Linter.LintMessage,
): Hotspot | undefined {
  return message.ruleId === "zedbee/cyclomatic-hotspot"
    ? hotspot(/^zedbee-cyclomatic-hotspot:(\d+):(\d+)$/u.exec(message.message))
    : undefined;
}

export function parseReadabilityHotspot(text: string): Hotspot | undefined {
  return hotspot(/^zedbee-readability:\d+:(\d+):(\d+)$/u.exec(text));
}
