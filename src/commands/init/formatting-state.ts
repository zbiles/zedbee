import { parse as parseJsonc } from "jsonc-parser";
import {
  type FormattingSetup,
  resolveFormattingSetup,
  ProjectPrettierTrustRequiredError,
} from "../../setup/prettier/formatter-setup.js";
import { evaluateExecutableProjectConfigs } from "../../setup/prettier/executable-imports.js";
import type {
  EvaluatedExecutableImports,
  InitFormattingScope,
} from "../../setup/types.js";
import type { InitRun } from "./run.js";

/** Discovered formatting plus what this invocation may do with it. */
export interface InitFormattingState {
  readonly setup: FormattingSetup;
  readonly allProjectsTrusted: boolean;
  readonly evaluatedImports: EvaluatedExecutableImports | undefined;
  /** Runs the same evaluation once the user consents in the prompt. */
  readonly evaluateForPrompt:
    | ((signal: AbortSignal) => Promise<EvaluatedExecutableImports | undefined>)
    | undefined;
  readonly scope: InitFormattingScope;
}

function initFormattingScope(
  requested: InitFormattingScope | undefined,
  configBefore: string | null,
  projectRoots: readonly string[],
): InitFormattingScope {
  return (
    requested ??
    (configBefore !== null
      ? (
          parseJsonc(configBefore).overrides as
            Array<{ generated?: string }> | undefined
        )?.some((entry) => entry.generated === "prettier-scope")
        ? "projects"
        : "repository"
      : undefined) ??
    (projectRoots.length > 0 && !projectRoots.includes(".")
      ? "projects"
      : "repository")
  );
}

export async function resolveInitFormatting(
  run: InitRun,
  configBefore: string | null,
): Promise<InitFormattingState> {
  const { options, repositoryRoot, canPrompt } = run;
  const formattingSetup = await resolveFormattingSetup(repositoryRoot);
  const allProjectsTrusted =
    formattingSetup.projectRoots.length > 0 &&
    formattingSetup.projectRoots.every((root) =>
      formattingSetup.storedTrustRoots.includes(root),
    );
  // Project mode enables every discovered project; a non-interactive run
  // needs invocation consent or an existing grant for each of them.
  if (
    options.formatting === "project" &&
    !options.trustProjectPrettier &&
    !canPrompt &&
    formattingSetup.projectRoots.some(
      (root) => !formattingSetup.storedTrustRoots.includes(root),
    )
  ) {
    throw new ProjectPrettierTrustRequiredError(formattingSetup.projectRoot);
  }
  // Package.json#prettier string references name a shared configuration
  // package; both executable file forms and shared packages get the same
  // separately consented one-time evaluation. Without consent, the copy
  // keeps its limitation.
  const executableTargets = formattingSetup.executableTargets;
  const evaluatedExecutableImports =
    options.formatting === "copy" &&
    options.trustProjectPrettier &&
    executableTargets.length > 0
      ? await evaluateExecutableProjectConfigs(
          repositoryRoot,
          formattingSetup.imported,
          executableTargets,
          options.signal ?? new AbortController().signal,
        )
      : undefined;
  const evaluateExecutableImportForUi =
    canPrompt && executableTargets.length > 0
      ? (signal: AbortSignal) =>
          evaluateExecutableProjectConfigs(
            repositoryRoot,
            formattingSetup.imported,
            executableTargets,
            options.signal === undefined
              ? signal
              : AbortSignal.any([signal, options.signal]),
          )
      : undefined;
  const effectiveCopyImport =
    evaluatedExecutableImports?.imported ?? formattingSetup.imported;
  if (
    options.formatting === "copy" &&
    !canPrompt &&
    effectiveCopyImport.limitations.length > 0
  ) {
    throw new Error(
      "The settings copy has unresolved limitations and cannot be applied noninteractively.",
    );
  }
  return {
    setup: formattingSetup,
    allProjectsTrusted,
    evaluatedImports: evaluatedExecutableImports,
    evaluateForPrompt: evaluateExecutableImportForUi,
    scope: initFormattingScope(
      options.formattingScope,
      configBefore,
      formattingSetup.projectRoots,
    ),
  };
}
