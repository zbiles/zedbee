import type { ESLint } from "eslint";
import type { CheckTarget } from "../../catalog/check-target.js";
import type { SnapshotSide } from "../../configuration/file-policy.js";
import { compareObservations } from "../../findings/observation-order.js";
import type { Observation } from "../../findings/types.js";
import { canonicalizeSnapshotRoot } from "../../project/snapshot-root.js";
import { MANAGED_SOURCE_PATH } from "../../project/source-paths.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../project/types.js";
import { findWorkspace } from "../../project/workspace-owner.js";
import { compareCodeUnits } from "../../shared/compare.js";
import type { CheckRunContext } from "../contract/adapter.js";
import { validatedBatchResults } from "../eslint/batch-results.js";
import { convertEslintMessage } from "../eslint/convert-message.js";
import type { ManagedEslintOptions } from "../eslint/load-engine.js";
import {
  groupFilesByRules,
  type ManagedEslintMode,
  type ReactCorrectnessConfigFactory,
} from "../eslint/managed-config.js";
import { contextSnapshot } from "../project/snapshot-side.js";
import { CheckIncompleteError } from "../results/incomplete-error.js";
import {
  groupAnalysisFailure,
  REACT_CHECK_LABEL,
  type ReactCheckId,
} from "./analysis-failure.js";
import type { ReactVersionResolver } from "./version.js";

export type ReactEslintEngineFactory = (
  options: ManagedEslintOptions,
) => Pick<ESLint, "lintFiles">;

export type ReactVersionResolverFactory = (
  inspection: RepositoryInspection,
) => Promise<ReactVersionResolver>;

export interface PreparedReactSide {
  readonly canonicalRoot: string;
  readonly groups: ReturnType<typeof groupFilesByRules>;
  readonly reactVersion?: string;
}

type PreparedGroup = PreparedReactSide["groups"][number];

export interface ReactEngines {
  readonly correctnessConfig: ReactCorrectnessConfigFactory;
  readonly createEngine: ReactEslintEngineFactory;
  readonly createVersionResolver: ReactVersionResolverFactory;
}

export interface ReactSideRequest {
  readonly target: CheckTarget;
  readonly side: SnapshotSide;
  /** Limits analysis to these files and those a policy always checks. */
  readonly selectedPaths?: ReadonlySet<string> | undefined;
}

/** One React check: selects files on a snapshot side, then lints them. */
export class ReactAnalysis {
  /** Kept per side: both sides may share one inspection. */
  private readonly versionResolvers: Readonly<
    Record<
      SnapshotSide,
      WeakMap<RepositoryInspection, Promise<ReactVersionResolver>>
    >
  > = { baseline: new WeakMap(), target: new WeakMap() };

  constructor(
    readonly id: ReactCheckId,
    private readonly mode: ManagedEslintMode,
    private readonly engines: ReactEngines,
  ) {}

  async prepare(
    context: CheckRunContext,
    request: ReactSideRequest,
  ): Promise<PreparedReactSide | undefined> {
    const failure = `${REACT_CHECK_LABEL[this.id]} analysis failed.`;
    context.signal.throwIfAborted();
    try {
      const { directory, inspection } = contextSnapshot(context, request.side);
      const canonicalRoot = await canonicalizeSnapshotRoot(directory);
      if (canonicalRoot !== inspection.snapshotRoot) throw new Error(failure);
      const workspace = findWorkspace(inspection, request.target.relativeRoot);
      if (workspace === undefined) return undefined;
      const groups = this.fileGroups(context, request, workspace);
      if (groups.length === 0) return undefined;
      const reactVersion =
        this.mode === "react-correctness"
          ? await this.reactVersion(request.side, inspection, workspace)
          : undefined;
      context.signal.throwIfAborted();
      return {
        canonicalRoot,
        groups,
        ...(reactVersion === undefined ? {} : { reactVersion }),
      };
    } catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof CheckIncompleteError) throw error;
      throw new Error(failure);
    }
  }

  createEngine(
    prepared: PreparedReactSide,
    group: PreparedGroup,
  ): Pick<ESLint, "lintFiles"> {
    return this.engines.createEngine({
      cwd: prepared.canonicalRoot,
      mode: this.mode,
      managedIgnores: [],
      ruleOverrides: group.rules,
      ...(group.accessibilitySettings === undefined
        ? {}
        : { accessibilitySettings: group.accessibilitySettings }),
      ...(prepared.reactVersion === undefined
        ? {}
        : {
            reactVersion: prepared.reactVersion,
            reactCorrectnessConfigFactory: this.engines.correctnessConfig,
          }),
    });
  }

  async observe(
    prepared: PreparedReactSide | undefined,
    signal: AbortSignal,
  ): Promise<readonly Observation[]> {
    if (prepared === undefined) return Object.freeze([]);
    const observations: Observation[] = [];
    for (const group of prepared.groups) {
      signal.throwIfAborted();
      try {
        const engine = this.createEngine(prepared, group);
        const results = await engine.lintFiles([...group.files]);
        signal.throwIfAborted();
        for (const { file: path, result } of validatedBatchResults(
          prepared.canonicalRoot,
          group.files,
          results,
        )) {
          observations.push(
            ...result.messages.map((message) =>
              convertEslintMessage(
                path,
                message,
                prepared.canonicalRoot,
                this.id,
              ),
            ),
          );
        }
      } catch (error) {
        throw groupAnalysisFailure(error, signal, this.id, group.files);
      }
    }
    return Object.freeze(observations.sort(compareObservations));
  }

  private fileGroups(
    { policyForFile }: CheckRunContext,
    { side, selectedPaths }: ReactSideRequest,
    workspace: WorkspaceInspection,
  ): PreparedReactSide["groups"] {
    const files = workspace.sourceFiles
      .filter(
        (path) =>
          MANAGED_SOURCE_PATH.test(path) &&
          (selectedPaths === undefined ||
            selectedPaths.has(path) ||
            policyForFile(this.id, path, side).when === "always"),
      )
      .sort(compareCodeUnits);
    return files.length === 0
      ? []
      : groupFilesByRules(files, side, policyForFile, this.id);
  }

  private async reactVersion(
    side: SnapshotSide,
    inspection: RepositoryInspection,
    workspace: WorkspaceInspection,
  ): Promise<string> {
    const resolvers = this.versionResolvers[side];
    let resolver = resolvers.get(inspection);
    if (resolver === undefined) {
      resolver = this.engines.createVersionResolver(inspection);
      resolvers.set(inspection, resolver);
    }
    const resolveVersion = await resolver;
    return (await resolveVersion(workspace)).version;
  }
}
