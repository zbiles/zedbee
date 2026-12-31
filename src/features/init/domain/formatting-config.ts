import { defined } from "../../../shared/defined.js";
import { parse, type ParseError } from "jsonc-parser";
import { isRecord } from "../../../shared/is-record.js";
import type {
  CreateInitProposalOptions,
  InitFormattingChoice,
  InitFormattingImport,
} from "../contract/types.js";

/** The `checks.formatting` entry written to a configuration init creates. */
export function newFormattingValue(
  formatting: FormattingConfigInput,
  severity: "error" | "off",
): unknown {
  switch (formatting.choice) {
    case "off":
      return "off";
    case "project":
      return {
        engine: (formatting.rootProject ?? true) ? "project" : "managed",
        severity,
      };
    case "copy":
      return {
        severity,
        settings: formatting.imported?.settings ?? {},
        generated: "prettier-copy",
      };
    case "managed":
      return severity;
  }
}

function isProjectEngineOverride(entry: unknown): boolean {
  return (
    isRecord(entry) &&
    entry.generated === "prettier-engine" &&
    isRecord(entry.checks) &&
    isRecord(entry.checks.formatting) &&
    entry.checks.formatting.engine === "project"
  );
}

/** An existing explicit engine or off choice survives repeat init untouched. */
export function existingFormattingChoice(
  before: string | null,
): InitFormattingChoice {
  if (before === null) return "managed";
  const errors: ParseError[] = [];
  const parsed: unknown = parse(before, errors, { allowTrailingComma: true });
  if (errors.length > 0 || !isRecord(parsed) || !isRecord(parsed.checks))
    return "managed";
  const formatting = parsed.checks.formatting;
  if (formatting === "off") return "off";
  if (isRecord(formatting)) {
    if (formatting.severity === "off") return "off";
    if (formatting.generated === "prettier-copy") return "copy";
    if (formatting.engine === "project") return "project";
  }
  return Array.isArray(parsed.overrides) &&
    parsed.overrides.some(isProjectEngineOverride)
    ? "project"
    : "managed";
}

export interface FormattingConfigInput {
  readonly choice: InitFormattingChoice;
  readonly imported?: InitFormattingImport;
  /** Nested project roots that receive generated engine overrides. */
  readonly projectRoots?: readonly string[];
  /** Whether the repository root itself runs the project engine. */
  readonly rootProject?: boolean;
}

export function formattingConfigForInit(
  options: CreateInitProposalOptions,
): FormattingConfigInput | undefined {
  if (options.formatting === undefined) return undefined;
  return {
    choice: options.formatting,
    ...defined({ imported: options.formattingImport }),
    ...(options.formatting === "project"
      ? {
          projectRoots: options.formattingProjectRoots ?? [],
          rootProject: options.formattingRootProject ?? true,
        }
      : {}),
  };
}
