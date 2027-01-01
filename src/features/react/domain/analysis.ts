import { defined } from "../../../shared/defined.js";
import type { ESLint } from "eslint";
import type { CheckTarget } from "../../../core/catalog/check-target.js";
import type { SnapshotSide } from "../../../core/configuration/file-policy.js";
import { compareObservations } from "../../../core/findings/observation-order.js";
import type { Observation } from "../../../core/findings/types.js";
import { canonicalizeSnapshotRoot } from "../../../core/files/snapshot-root.js";
import { MANAGED_SOURCE_PATH } from "../../../core/project/source-paths.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../../core/project/types.js";
import { findWorkspace } from "../../../core/project/workspace-owner.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import {
  validatedBatchResults,
  convertEslintMessage,
  groupFilesByRules,
  type ManagedEslintMode,
  type ReactCorrectnessConfigFactory,
  type ManagedEslintFactory,
} from "../../managed-eslint/index.js";
import { contextSnapshot } from "../../../core/checks/project/snapshot-side.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import {
  groupAnalysisFailure,
  REACT_CHECK_LABEL,
  type ReactCheckId,
} from "./analysis-failure.js";
import type { ReactVersionResolver } from "./version.js";

/** Libraries whose lowercase tags are not DOM elements, such as `<mesh>`. */
const OWN_ELEMENT_LIBRARIES = new Set(["@react-three/fiber"]);

type ReactVersionResolverFactory = (
  inspection: RepositoryInspection,
) => Promise<ReactVersionResolver>;

export interface PreparedReactSide {
  readonly canonicalRoot: string;
  readonly groups: ReturnType<typeof groupFilesByRules>;
  readonly reactVersion?: string;
  readonly ownElements: boolean;
}

type PreparedGroup = PreparedReactSide["groups"][number];

export interface ReactEngines {
  readonly correctnessConfig: ReactCorrectnessConfigFactory;
  readonly createEngine: ManagedEslintFactory;
  readonly createVersionResolver: ReactVersionResolverFactory;
}

interface ReactSideRequest {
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
        ownElements: workspace.dependencyDeclarations.some(({ name }) =>
          OWN_ELEMENT_LIBRARIES.has(name),
        ),
        ...defined({ reactVersion }),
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
      ...defined({ accessibilitySettings: group.accessibilitySettings }),
      ...(prepared.reactVersion === undefined
        ? {}
        : {
            reactVersion: prepared.reactVersion,
            reactRenderer: { ownElements: prepared.ownElements },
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
