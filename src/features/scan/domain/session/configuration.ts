import { defined } from "../../../../shared/defined.js";
import type { ResolvedConfig } from "../../../../core/configuration/resolved-config.js";
import type { GitClient } from "../../../../core/git/client.js";
import {
  bootstrapGitPolicy,
  resolveGitResourcePolicy,
} from "../../../../core/git/resource-policy.js";
import { sanitizeScanSourceIdentity } from "../../../reports/index.js";
import type { BaseComparison, SessionRun } from "./session-run.js";
import type { AnalysisSessionOptions } from "./types.js";

export async function bootstrapGitClient(run: SessionRun): Promise<GitClient> {
  const { options, dependencies, resources } = run;
  const bootstrapResourcePolicy = bootstrapGitPolicy(options);
  let bootstrapGit = dependencies.createGitClient(options.repositoryRoot, {
    resourcePolicy: bootstrapResourcePolicy,
  });
  if (
    options.baseRef === undefined &&
    resources.selectedComparison === undefined &&
    dependencies.captureIndexComparison !== undefined
  ) {
    resources.selectedComparison = await dependencies.captureIndexComparison(
      bootstrapGit,
      options.signal,
    );
  }
  if (resources.selectedComparison !== undefined)
    bootstrapGit = resources.selectedComparison.bind(bootstrapGit);
  return bootstrapGit;
}

function withDiagnosticPolicy(
  config: ResolvedConfig,
  options: AnalysisSessionOptions,
): ResolvedConfig {
  if (options.diagnosticMessages === undefined) return config;
  if (!["contextual", "source-free"].includes(options.diagnosticMessages))
    throw new TypeError("Invalid diagnostic message policy");
  return Object.freeze({
    ...config,
    reporting: Object.freeze({
      ...config.reporting,
      messages: options.diagnosticMessages,
    }),
  });
}

export async function loadSessionConfig(
  run: SessionRun,
  bootstrapGit: GitClient,
): Promise<{
  readonly config: ResolvedConfig;
  readonly baseComparison: BaseComparison | undefined;
}> {
  const { options, dependencies, state } = run;
  if (options.baseRef === undefined) {
    const config = await dependencies.loadIndexConfig(
      options.repositoryRoot,
      bootstrapGit,
      options.configPath,
      options.signal,
    );
    return {
      config: withDiagnosticPolicy(config, options),
      baseComparison: undefined,
    };
  }
  run.enterPhase("baseline-resolution");
  const baseComparison = await dependencies.resolveBaseComparison(
    bootstrapGit,
    options.baseRef,
    options.signal,
  );
  state.source = sanitizeScanSourceIdentity({
    mode: "base",
    baseline: baseComparison.baselineCommit,
    target: baseComparison.targetCommit,
    requestedBase: baseComparison.requestedBase,
  });
  run.enterPhase("configuration");
  const config = await dependencies.loadCommitConfig({
    repositoryRoot: options.repositoryRoot,
    git: bootstrapGit,
    targetCommit: baseComparison.targetCommit,
    explicitConfigPath: options.configPath,
    signal: options.signal,
  });
  return { config: withDiagnosticPolicy(config, options), baseComparison };
}

export function createSessionGit(
  run: SessionRun,
  config: ResolvedConfig,
): GitClient {
  const { options, dependencies, resources } = run;
  const resourcePolicy = resolveGitResourcePolicy(config.git, {
    ...defined({ timeout: options.timeout }),
    ...(options.noTimeout ? { noTimeout: true } : {}),
  });
  options.onConfiguration?.(config);
  run.signal.throwIfAborted();
  run.enterPhase("change-discovery");
  const git = dependencies.createGitClient(options.repositoryRoot, {
    resourcePolicy,
    onSoftTimeout: () =>
      options.onEvent?.({
        type: "git-soft-timeout",
        checkId: "zedbee",
        target: ".",
        timestamp: dependencies.clock(),
      }),
  });
  return resources.selectedComparison === undefined
    ? git
    : resources.selectedComparison.bind(git);
}
