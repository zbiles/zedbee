import { defined } from "../../../shared/defined.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import {
  type ImportableNativeConfig,
  type ProjectFormatSupport,
  type ProjectFormatResult,
  type ProjectPrettierFailure,
  type ProjectPrettierReply,
  type ProjectPrettierRequest,
  PROJECT_PRETTIER_ERROR_CODES,
} from "../../../core/checks/contract/project-prettier.js";
import {
  formattingSettingsSchema,
  type FormattingSettings,
} from "../../../core/configuration/checks/formatting.js";
import { normalizeRepositoryRelativePath } from "../../../shared/repository-path.js";
import { isRecord } from "../../../shared/is-record.js";

const KNOWN_FAILURE_CODES: ReadonlySet<string> = new Set(
  PROJECT_PRETTIER_ERROR_CODES,
);

function exactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && own.every((key) => keys.includes(key));
}

function validId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

type RequestFields = Record<string, unknown> & { readonly id: number };

function invalidFields(): TypeError {
  return new TypeError("Invalid project formatter request fields");
}

function parseClassifyRequest(value: RequestFields): ProjectPrettierRequest {
  if (
    !exactKeys(value, ["id", "operation", "file"]) ||
    typeof value.file !== "string"
  )
    throw invalidFields();
  normalizeRepositoryRelativePath(value.file);
  return { id: value.id, operation: "classify", file: value.file };
}

function parseFormatRequest(value: RequestFields): ProjectPrettierRequest {
  if (!exactKeys(value, ["id", "operation", "file", "source"]))
    throw invalidFields();
  if (typeof value.file !== "string" || typeof value.source !== "string") {
    throw new TypeError("Invalid project formatter request");
  }
  normalizeRepositoryRelativePath(value.file);
  if (byteLength(value.source) > LIMITS.projectPrettier.sourceBytes) {
    throw new TypeError("Project formatter source exceeds its limit");
  }
  return {
    id: value.id,
    operation: "format",
    file: value.file,
    source: value.source,
  };
}

/** A relative package reference needs the file it is relative to. */
function isConfigPackageReference(
  reference: unknown,
  hasOrigin: boolean,
): reference is string {
  return (
    typeof reference === "string" &&
    reference.length > 0 &&
    reference.length <= 214 &&
    (hasOrigin || !reference.startsWith(".")) &&
    !reference.startsWith("/") &&
    !reference.includes("\\") &&
    !reference.includes(":")
  );
}

function parseConfigPackageImport(
  value: RequestFields,
): ProjectPrettierRequest {
  const { configPackage, originConfig } = value;
  const keys = ["id", "operation", "configPackage"];
  if (originConfig !== undefined) keys.push("originConfig");
  if (
    !exactKeys(value, keys) ||
    !isConfigPackageReference(configPackage, originConfig !== undefined) ||
    (originConfig !== undefined && typeof originConfig !== "string")
  )
    throw invalidFields();
  if (originConfig !== undefined) normalizeRepositoryRelativePath(originConfig);
  return {
    id: value.id,
    operation: "importConfig",
    ...defined({ originConfig }),
    configPackage,
  };
}

function parseImportRequest(value: RequestFields): ProjectPrettierRequest {
  if ("configPackage" in value) return parseConfigPackageImport(value);
  if (!exactKeys(value, ["id", "operation", "configFile"]))
    throw invalidFields();
  if (typeof value.configFile !== "string") {
    throw new TypeError("Invalid project formatter request");
  }
  normalizeRepositoryRelativePath(value.configFile);
  return {
    id: value.id,
    operation: "importConfig",
    configFile: value.configFile,
  };
}

export function parseProjectRequest(value: unknown): ProjectPrettierRequest {
  if (!isRecord(value) || !validId(value.id)) {
    throw new TypeError("Invalid project formatter request");
  }
  const fields = { ...value, id: value.id };
  switch (value.operation) {
    case "classify":
      return parseClassifyRequest(fields);
    case "format":
      return parseFormatRequest(fields);
    case "importConfig":
      return parseImportRequest(fields);
    default:
      throw new TypeError("Invalid project formatter operation");
  }
}

function parseIgnoredResult(
  value: Record<string, unknown>,
): Extract<ProjectFormatSupport, { kind: "ignored" }> {
  if (
    !exactKeys(value, ["kind", "reason"]) ||
    (value.reason !== "prettierignore" &&
      value.reason !== "gitignore" &&
      value.reason !== "unsupported")
  ) {
    throw new TypeError("Invalid ignored result");
  }
  return { kind: "ignored", reason: value.reason };
}

function parseSupportResult(value: unknown): ProjectFormatSupport {
  if (!isRecord(value) || typeof value.kind !== "string") {
    throw new TypeError("Invalid project format support result");
  }
  if (value.kind === "supported") {
    if (
      !exactKeys(value, ["kind"]) &&
      !exactKeys(value, ["kind", "configFile"])
    ) {
      throw new TypeError("Invalid supported result");
    }
    if (value.configFile === undefined) return { kind: "supported" };
    if (typeof value.configFile !== "string") {
      throw new TypeError("Invalid supported config path");
    }
    const configFile = normalizeRepositoryRelativePath(value.configFile);
    return { kind: "supported", configFile };
  }
  if (value.kind === "ignored") return parseIgnoredResult(value);
  throw new TypeError("Invalid project format support result");
}

function parseSettings(
  value: unknown,
  field: string,
): Partial<FormattingSettings> {
  const parsed = formattingSettingsSchema.partial().strict().safeParse(value);
  if (!parsed.success) {
    throw new TypeError(`Invalid ${field} in the project formatter reply`);
  }
  return parsed.data as unknown as Partial<FormattingSettings>;
}

/** A non-empty pattern string or a non-empty list of non-empty patterns. */
export function isPatternList(
  value: unknown,
): value is string | readonly string[] {
  if (typeof value === "string") return value.length > 0;
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === "string" && item.length > 0)
  );
}

function parsePatternList(
  value: unknown,
  field: string,
): string | readonly string[] {
  if (!isPatternList(value)) {
    throw new TypeError(
      `Invalid ${field} pattern in the project formatter reply`,
    );
  }
  return Array.isArray(value) ? Object.freeze([...value]) : value;
}

function parseFormatResult(value: unknown): ProjectFormatResult {
  if (!isRecord(value) || typeof value.kind !== "string") {
    throw new TypeError("Invalid project format result");
  }
  if (value.kind === "formatted") {
    if (!exactKeys(value, ["kind", "text"]) || typeof value.text !== "string") {
      throw new TypeError("Invalid formatted result");
    }
    if (byteLength(value.text) > LIMITS.projectPrettier.messageBytes) {
      throw new TypeError("Formatted output exceeds its limit");
    }
    return { kind: "formatted", text: value.text };
  }
  if (value.kind === "ignored") {
    return parseIgnoredResult(value);
  }
  throw new TypeError("Invalid project format result");
}

const FAILURE_FIELDS: ReadonlySet<string> = new Set([
  "code",
  "message",
  "projectRoot",
  "file",
  "syntaxErrorLine",
]);

function parseFailure(value: unknown): ProjectPrettierFailure {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => !FAILURE_FIELDS.has(key)) ||
    typeof value.code !== "string" ||
    !KNOWN_FAILURE_CODES.has(value.code) ||
    typeof value.message !== "string" ||
    value.message.length === 0 ||
    value.message.length > LIMITS.projectPrettier.failureMessageLength ||
    typeof value.projectRoot !== "string" ||
    (value.file !== undefined && typeof value.file !== "string") ||
    (value.syntaxErrorLine !== undefined && !validId(value.syntaxErrorLine))
  ) {
    throw new TypeError("Invalid project formatter failure");
  }
  return {
    code: value.code as ProjectPrettierFailure["code"],
    message: value.message,
    projectRoot: value.projectRoot,
    ...defined({ file: value.file, syntaxErrorLine: value.syntaxErrorLine }),
  };
}

function parseImportableConfig(value: unknown): ImportableNativeConfig {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["settings", "overrides", "limitations"])
  ) {
    throw new TypeError("Invalid imported configuration reply");
  }
  const settings = parseSettings(value.settings, "imported settings");
  if (
    !Array.isArray(value.overrides) ||
    value.overrides.length > LIMITS.projectPrettier.importOverrides
  ) {
    throw new TypeError("Invalid imported configuration overrides");
  }
  const overrides = value.overrides.map((entry) => {
    if (!isRecord(entry)) {
      throw new TypeError("Invalid imported configuration override");
    }
    const keys = Object.keys(entry).filter((key) => key !== "excludeFiles");
    if (
      keys.length !== 2 ||
      !keys.includes("files") ||
      !keys.includes("settings")
    ) {
      throw new TypeError("Invalid imported configuration override fields");
    }
    const files = parsePatternList(entry.files, "override files");
    const excludeFiles =
      entry.excludeFiles === undefined
        ? undefined
        : parsePatternList(entry.excludeFiles, "override excludeFiles");
    const overrideSettings = parseSettings(entry.settings, "override settings");
    if (Object.keys(overrideSettings).length === 0) {
      throw new TypeError("Imported configuration override has no settings");
    }
    return {
      files,
      ...defined({ excludeFiles }),
      settings: overrideSettings,
    };
  });
  if (
    !Array.isArray(value.limitations) ||
    value.limitations.length > LIMITS.projectPrettier.importLimitations ||
    value.limitations.some(
      (entry) =>
        typeof entry !== "string" ||
        entry.length === 0 ||
        entry.length > LIMITS.projectPrettier.importLimitationLength,
    )
  ) {
    throw new TypeError("Invalid imported configuration limitations");
  }
  return Object.freeze({
    settings,
    overrides: Object.freeze(overrides),
    limitations: Object.freeze([...value.limitations]),
  });
}

export function parseProjectReply(
  value: unknown,
  expectedId: number,
): ProjectPrettierReply {
  if (!isRecord(value) || value.id !== expectedId) {
    throw new TypeError("Project formatter reply does not match its request");
  }
  if (value.operation === "classify") {
    if (!exactKeys(value, ["id", "operation", "result"])) {
      throw new TypeError("Invalid project formatter reply fields");
    }
    return {
      id: expectedId,
      operation: "classify",
      result: parseSupportResult(value.result),
    };
  }
  if (value.operation === "format") {
    if (!exactKeys(value, ["id", "operation", "result"])) {
      throw new TypeError("Invalid project formatter reply fields");
    }
    return {
      id: expectedId,
      operation: "format",
      result: parseFormatResult(value.result),
    };
  }
  if (value.operation === "importConfig") {
    if (!exactKeys(value, ["id", "operation", "result"])) {
      throw new TypeError("Invalid project formatter reply fields");
    }
    if (
      byteLength(JSON.stringify(value.result)) >
      LIMITS.files.configBytes * 4
    ) {
      throw new TypeError("Imported configuration exceeds its limit");
    }
    return {
      id: expectedId,
      operation: "importConfig",
      result: parseImportableConfig(value.result),
    };
  }
  if (value.operation === "error") {
    if (!exactKeys(value, ["id", "operation", "failure"])) {
      throw new TypeError("Invalid project formatter reply fields");
    }
    return {
      id: expectedId,
      operation: "error",
      failure: parseFailure(value.failure),
    };
  }
  throw new TypeError("Invalid project formatter reply operation");
}
