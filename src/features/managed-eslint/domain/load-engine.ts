import { ESLint } from "eslint";
import { resolve } from "node:path";
import { assertInspectorPaths } from "../data/inspector-paths.js";
import { managedConfig, type ManagedConfigOptions } from "./managed-config.js";
import { ManagedEslintFailure } from "../../../core/checks/failures/eslint-failure.js";
import {
  analysisKey,
  analysisStore,
} from "../../../core/findings/analysis-reuse.js";
import { canonicalizeSnapshotRoot } from "../../../core/files/snapshot-root.js";
import { readContainedFile } from "../../../core/files/read-contained-file.js";
import { captureSnapshotRegistry } from "../../../core/files/capture-snapshot-registry.js";
import {
  capturedSourceInput,
  capturedSourceRegistry,
  hasAnalysisSourceCapture,
} from "../../../core/files/source-capture.js";

export interface ManagedEslintOptions extends ManagedConfigOptions {
  readonly cwd: string;
}

const rawComplexity = Symbol("common complexity traversal");

class ManagedEslint extends ESLint {
  readonly #cwd: string;
  readonly #mode: ManagedConfigOptions["mode"];
  readonly #identity: string | undefined;

  constructor(
    options: ConstructorParameters<typeof ESLint>[0] & { cwd: string },
    mode: ManagedConfigOptions["mode"],
    identity: string | undefined,
  ) {
    super(options);
    this.#cwd = options.cwd;
    this.#mode = mode;
    this.#identity = identity;
  }

  override async lintFiles(
    patterns: string | string[],
  ): Promise<ESLint.LintResult[]> {
    const paths = typeof patterns === "string" ? [patterns] : patterns;
    await assertInspectorPaths(this.#cwd, paths);
    const store = analysisStore<Promise<ESLint.LintResult[]>>(rawComplexity);
    if (store === undefined && !hasAnalysisSourceCapture())
      return super.lintFiles(patterns);
    const root = await canonicalizeSnapshotRoot(this.#cwd);
    const livePaths = paths.filter(
      (path) => capturedSourceInput(root, path) === undefined,
    );
    const liveRegistry = await captureSnapshotRegistry(root, livePaths);
    const results: ESLint.LintResult[] = [];
    for (const path of [...new Set(paths)]) {
      const registry = capturedSourceRegistry(root, [path]) ?? liveRegistry;
      if (registry.resolve(path) === undefined) continue;
      // Parser ownership alone remains live; only an explicit input view
      // supplies previously acquired bytes through the trusted boundary.
      const source = await readContainedFile(registry, path);
      const filePath = resolve(this.#cwd, path);
      const key =
        this.#mode === "complexity" && this.#identity !== undefined
          ? analysisKey([this.#identity, filePath, source])
          : undefined;
      let pending = key === undefined ? undefined : store?.get(key);
      if (pending === undefined) {
        pending = super.lintText(source, { filePath });
        if (key !== undefined)
          store?.set(key, pending, source.length * 32 + 4096);
      }
      try {
        results.push(...structuredClone(await pending));
      } catch (error) {
        if (key !== undefined) store?.delete(key);
        throw new ManagedEslintFailure(path, error);
      }
    }
    return results;
  }
}

/** Builds the ESLint that a check runs; tests can replace it. */
export type ManagedEslintFactory = (
  options: ManagedEslintOptions,
) => Pick<ESLint, "lintFiles">;

export function createManagedEslint(options: ManagedEslintOptions): ESLint {
  const { cwd, ...configOptions } = options;
  return new ManagedEslint(
    {
      cwd,
      overrideConfigFile: true,
      overrideConfig: [...managedConfig(configOptions)],
      fix: false,
      errorOnUnmatchedPattern: false,
      globInputPaths: false,
      ignore: false,
    },
    options.mode,
    analysisKey(configOptions),
  );
}
