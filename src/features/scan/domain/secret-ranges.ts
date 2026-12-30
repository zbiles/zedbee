import { checkDefinition } from "../../../core/catalog/check-definitions.js";
import type { CheckResult, Finding } from "../../../core/findings/types.js";
import { normalizeRepositoryRelativePath } from "../../../shared/repository-path.js";

interface SecretRange {
  readonly startLine: number;
  readonly endLine: number;
}

function normalizedPath(file: string): string | undefined {
  try {
    return normalizeRepositoryRelativePath(file);
  } catch {
    return undefined;
  }
}

function secretRange(
  finding: Finding,
): { readonly file: string; readonly range: SecretRange } | undefined {
  const location = finding.location;
  const startLine = location?.startLine;
  if (
    location === undefined ||
    startLine === undefined ||
    !Number.isSafeInteger(startLine) ||
    startLine < 1
  ) {
    return undefined;
  }
  const file = normalizedPath(location.file);
  if (file === undefined) return undefined;
  const endLine =
    Number.isSafeInteger(location.endLine) &&
    location.endLine !== undefined &&
    location.endLine >= startLine
      ? location.endLine
      : startLine;
  return { file, range: { startLine, endLine } };
}

/** Lines that secret findings cover, whether or not those findings are shown. */
export class SecretLines {
  private readonly ranges = new Map<string, SecretRange[]>();
  private readonly normalized = new Map<string, string | undefined>();

  constructor(checks: readonly CheckResult[]) {
    for (const check of checks) {
      for (const finding of check.findings) {
        if (!checkDefinition(finding.check)?.redactsSource) continue;
        const secret = secretRange(finding);
        if (secret === undefined) continue;
        const fileRanges = this.ranges.get(secret.file) ?? [];
        fileRanges.push(secret.range);
        this.ranges.set(secret.file, fileRanges);
      }
    }
  }

  normalize(file: string): string | undefined {
    if (!this.normalized.has(file))
      this.normalized.set(file, normalizedPath(file));
    return this.normalized.get(file);
  }

  covers(file: string, line: number): boolean {
    const normalized = this.normalize(file);
    if (normalized === undefined) return false;
    return (this.ranges.get(normalized) ?? []).some(
      ({ startLine, endLine }) => line >= startLine && line <= endLine,
    );
  }
}
