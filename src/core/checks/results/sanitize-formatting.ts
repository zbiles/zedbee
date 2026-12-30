import type {
  FormattingCoverage,
  FormattingProvenance,
} from "../../findings/types.js";
import { displayLabel } from "../../../shared/display-text.js";
import { normalizeRepositoryRelativePath } from "../../../shared/repository-path.js";

const PROVENANCE_ENGINES = new Set(["managed", "project"]);

/** Provenance may never carry secrets, absolute paths, or engine internals. */
export function sanitizeFormattingProvenance(
  value: unknown,
): readonly FormattingProvenance[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) {
    throw new TypeError("Adapter returned invalid formatting provenance");
  }
  return Object.freeze(
    value.map((entry) => {
      if (typeof entry !== "object" || entry === null) {
        throw new TypeError("Adapter returned invalid formatting provenance");
      }
      const record = entry as Record<string, unknown>;
      if (
        Object.keys(record).length !== 4 ||
        !PROVENANCE_ENGINES.has(String(record.engine)) ||
        typeof record.version !== "string" ||
        record.version.length === 0 ||
        record.version.length > 64 ||
        !/^[0-9][0-9a-zA-Z.\-+]*$/u.test(record.version) ||
        typeof record.projectRoot !== "string" ||
        !Array.isArray(record.configFiles) ||
        record.configFiles.length > 32 ||
        record.configFiles.some(
          (path) => typeof path !== "string" || path.length === 0,
        )
      ) {
        throw new TypeError("Adapter returned invalid formatting provenance");
      }
      return Object.freeze({
        engine: record.engine as FormattingProvenance["engine"],
        version: record.version,
        projectRoot:
          record.projectRoot === "."
            ? "."
            : displayLabel(
                normalizeRepositoryRelativePath(record.projectRoot),
                "provenance project root",
              ),
        configFiles: Object.freeze(
          record.configFiles.map((path) =>
            displayLabel(
              normalizeRepositoryRelativePath(String(path)),
              "provenance config file",
            ),
          ),
        ),
      });
    }),
  );
}

export function sanitizeFormattingCoverage(
  value: FormattingCoverage,
): FormattingCoverage {
  const count = (value: number): number => {
    if (!Number.isSafeInteger(value) || value < 0)
      throw new TypeError("Invalid formatting coverage count");
    return value;
  };
  return Object.freeze({
    checkedFiles: count(value.checkedFiles),
    ignoredFiles: count(value.ignoredFiles),
    unsupportedFiles: count(value.unsupportedFiles),
  });
}
