import { SOURCE_PATH } from "../../core/project/source-paths.js";
import { normalizeRepositoryPath } from "../../shared/repository-path.js";
import { memoizeCompilerDecision } from "./decision-cache.js";
import {
  COMPILER_DEPENDENCY,
  COMPILER_CONFIGURATION,
  isOrdinaryCompilerPath,
  ordinaryOpenApiEdits,
  changedCompilerPaths,
} from "./paths.js";
import { posix, relative, resolve, sep, isAbsolute } from "node:path";
import type { RepositoryInspection } from "../../core/project/types.js";
import type { InspectionContext } from "../contract/adapter.js";
import { compilerConfigurationInputsForInspection } from "../typescript/configuration-paths.js";

export function compilerPolicyInputPaths(
  context: InspectionContext,
): ReadonlySet<string> {
  const paths = new Set<string>();
  for (const policy of [context.config, context.filePolicyConfig]) {
    if (policy?.configPath === undefined) continue;
    const path = relative(
      context.repositoryRoot,
      resolve(context.repositoryRoot, policy.configPath),
    );
    if (
      path !== "" &&
      !isAbsolute(path) &&
      path !== ".." &&
      !path.startsWith(`..${sep}`)
    )
      paths.add(normalizeRepositoryPath(path));
  }
  return paths;
}

interface CompilerChangeClassification {
  readonly sourcePaths: ReadonlySet<string>;
  readonly broadPaths: ReadonlySet<string>;
  readonly unclassifiedPaths: ReadonlySet<string>;
  readonly localNpmInputs: ReadonlySet<string>;
  readonly separateNpmRoots: ReadonlySet<string>;
  readonly requiresBroadComparison: boolean;
  readonly complete: boolean;
}

/** Folders with their own npm installation, sharing nothing with the others. */
function findSeparateNpmRoots(
  target: RepositoryInspection,
  inspections: readonly RepositoryInspection[],
): ReadonlySet<string> {
  const isSeparateIn = (inspection: RepositoryInspection, root: string) =>
    !inspection.workspaces.some(({ relativeRoot }) => relativeRoot === ".") &&
    !inspection.lockfiles.some((path) => !path.includes("/")) &&
    inspection.lockfiles.includes(`${root}/package-lock.json`) &&
    inspection.workspaces.some(
      (workspace) =>
        workspace.relativeRoot === root &&
        workspace.dependencyDeclarations.every(
          ({ specifier }) =>
            !/^(?:workspace:|file:|link:|[./\\])/iu.test(specifier),
        ),
    );
  return new Set(
    target.workspaces
      .map(({ relativeRoot }) => relativeRoot)
      .filter(
        (root) =>
          root !== "." &&
          !root.includes("/") &&
          inspections.every((inspection) => isSeparateIn(inspection, root)),
      ),
  );
}

/** Repository files the compiler depends on beyond ordinary source. */
interface CompilerInputs {
  readonly configurations: Set<string>;
  readonly dependencies: Set<string>;
}

/** Sorts each changed path by how far its change can reach. */
class CompilerChanges {
  private readonly paths: ReadonlySet<string>;
  private readonly sourcePaths = new Set<string>();
  private readonly broadPaths = new Set<string>();
  private readonly unclassifiedPaths = new Set<string>();
  private readonly localNpmInputs = new Set<string>();
  private separateNpmRoots: ReadonlySet<string> = new Set();
  private requiresBroadComparison = false;

  constructor(private readonly context: InspectionContext) {
    this.paths = changedCompilerPaths(context.changeSet);
  }

  /** Both rename endpoints and both captured inventories precede extension hints. */
  async classify(): Promise<CompilerChangeClassification> {
    const { baselineInspection, targetInspection } = this.context;
    const inspections = [baselineInspection, targetInspection];
    if (inspections.some(({ workspaces }) => workspaces.length > 32))
      return this.incomplete();
    this.separateNpmRoots = findSeparateNpmRoots(targetInspection, inspections);
    const inputs = await this.collectInputs(new Set(inspections));
    if (inputs === undefined) return this.incomplete();
    const ordinaryDocs = await ordinaryOpenApiEdits(this.context);
    for (const path of this.paths) this.place(path, inputs, ordinaryDocs);
    return this.classification(true);
  }

  /** Undefined when some configuration could not be followed completely. */
  private async collectInputs(
    inspections: ReadonlySet<RepositoryInspection>,
  ): Promise<CompilerInputs | undefined> {
    const { signal } = this.context;
    const configurations = new Set(compilerPolicyInputPaths(this.context));
    const dependencies = new Set<string>();
    for (const inspection of inspections) {
      for (const path of inspection.lockfiles) dependencies.add(path);
      for (const workspace of inspection.workspaces) {
        signal?.throwIfAborted();
        for (const path of workspace.sourceFiles)
          if (this.paths.has(path)) this.sourcePaths.add(path);
        dependencies.add(workspace.manifestPath);
        const inputs = await compilerConfigurationInputsForInspection(
          inspection,
          workspace,
          signal,
        );
        signal?.throwIfAborted();
        if (!inputs.complete) return undefined;
        for (const path of inputs.paths) configurations.add(path);
      }
    }
    return { configurations, dependencies };
  }

  private place(
    path: string,
    { configurations, dependencies }: CompilerInputs,
    ordinaryDocs: ReadonlySet<string>,
  ): void {
    const name = posix.basename(path);
    if (SOURCE_PATH.test(path)) this.sourcePaths.add(path);
    if (
      !configurations.has(path) &&
      (name === "package.json" || name === "package-lock.json") &&
      this.separateNpmRoots.has(posix.dirname(path))
    ) {
      this.localNpmInputs.add(path);
      this.broadPaths.add(path);
    } else if (
      configurations.has(path) ||
      dependencies.has(path) ||
      COMPILER_DEPENDENCY.test(name) ||
      COMPILER_CONFIGURATION.test(name) ||
      /\.d\.[cm]?ts$/iu.test(path)
    ) {
      this.requiresBroadComparison = true;
      this.broadPaths.add(path);
    } else if (
      !this.sourcePaths.has(path) &&
      !isOrdinaryCompilerPath(path) &&
      !ordinaryDocs.has(path)
    ) {
      this.unclassifiedPaths.add(path);
      this.broadPaths.add(path);
    }
  }

  private incomplete(): CompilerChangeClassification {
    this.requiresBroadComparison = true;
    return this.classification(false);
  }

  private classification(complete: boolean): CompilerChangeClassification {
    return {
      sourcePaths: this.sourcePaths,
      broadPaths: this.broadPaths,
      unclassifiedPaths: this.unclassifiedPaths,
      localNpmInputs: this.localNpmInputs,
      separateNpmRoots: this.separateNpmRoots,
      requiresBroadComparison: this.requiresBroadComparison,
      complete,
    };
  }
}

async function acquireCompilerChanges(
  context: InspectionContext,
): Promise<CompilerChangeClassification> {
  context.signal?.throwIfAborted();
  return new CompilerChanges(context).classify();
}

export const classifyCompilerChanges = memoizeCompilerDecision(
  acquireCompilerChanges,
);
