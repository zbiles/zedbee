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

/**
 * Project mode enables every discovered project; a non-interactive run needs
 * invocation consent or an existing grant for each of them.
 */
function requireProjectTrust(
  { options, canPrompt }: InitRun,
  setup: FormattingSetup,
): void {
  if (options.formatting !== "project") return;
  if (options.trustProjectPrettier || canPrompt) return;
  if (
    !setup.projectRoots.every((root) => setup.storedTrustRoots.includes(root))
  )
    throw new ProjectPrettierTrustRequiredError(setup.projectRoot);
}

/**
 * Package.json#prettier string references name a shared configuration
 * package; both executable file forms and shared packages get the same
 * separately consented one-time evaluation. Without consent, the copy
 * keeps its limitation.
 */
async function evaluateImports(
  { options, repositoryRoot, canPrompt }: InitRun,
  { imported, executableTargets }: FormattingSetup,
): Promise<
  Pick<InitFormattingState, "evaluatedImports" | "evaluateForPrompt">
> {
  if (executableTargets.length === 0)
    return { evaluatedImports: undefined, evaluateForPrompt: undefined };
  const evaluate = (signal: AbortSignal) =>
    evaluateExecutableProjectConfigs(
      repositoryRoot,
      imported,
      executableTargets,
      signal,
    );
  return {
    evaluatedImports:
      options.formatting === "copy" && options.trustProjectPrettier
        ? await evaluate(options.signal ?? new AbortController().signal)
        : undefined,
    evaluateForPrompt: canPrompt
      ? (signal) =>
          evaluate(
            options.signal === undefined
              ? signal
              : AbortSignal.any([signal, options.signal]),
          )
      : undefined,
  };
}

export async function resolveInitFormatting(
  run: InitRun,
  configBefore: string | null,
): Promise<InitFormattingState> {
  const { options, repositoryRoot, canPrompt } = run;
  const formattingSetup = await resolveFormattingSetup(repositoryRoot);
  requireProjectTrust(run, formattingSetup);
  const evaluation = await evaluateImports(run, formattingSetup);
  const copied =
    evaluation.evaluatedImports?.imported ?? formattingSetup.imported;
  if (
    options.formatting === "copy" &&
    !canPrompt &&
    copied.limitations.length > 0
  ) {
    throw new Error(
      "The settings copy has unresolved limitations and cannot be applied noninteractively.",
    );
  }
  return {
    setup: formattingSetup,
    allProjectsTrusted:
      formattingSetup.projectRoots.length > 0 &&
      formattingSetup.projectRoots.every((root) =>
        formattingSetup.storedTrustRoots.includes(root),
      ),
    ...evaluation,
    scope: initFormattingScope(
      options.formattingScope,
      configBefore,
      formattingSetup.projectRoots,
    ),
  };
}
