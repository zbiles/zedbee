import { prettierParserFor } from "#src/core/checks/applicability/formatting-paths.js";
import { runAnalyzerJob } from "#src/features/check-workers/index.js";
import type { FormattingSettings } from "#src/core/configuration/checks/formatting.js";
import { normalizeRepositoryRelativePath } from "#src/shared/repository-path.js";

export async function formatWorkingSource(
  input: {
    readonly file: string;
    readonly source: string;
    readonly settings: Readonly<FormattingSettings>;
  },
  options: { readonly signal?: AbortSignal } = {},
): Promise<string> {
  const file = normalizeRepositoryRelativePath(input.file);
  const parser = prettierParserFor(file);
  if (parser === undefined) {
    throw new TypeError("Expected a supported Prettier file path");
  }
  return runAnalyzerJob(
    {
      version: 1,
      checkId: "formatting",
      operation: "format-working-source",
      input: { ...input, file },
    },
    options,
  );
}
