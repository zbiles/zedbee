import { ESLint } from "eslint";
import { resolve } from "node:path";
import { assertInspectorPaths } from "../data/inspector-paths.js";
import {
  managedConfig,
  ruleCheckId,
  type ManagedConfigOptions,
} from "./managed-config.js";
import { managedRuleInventory } from "../../../core/configuration/checks/eslint-rules.js";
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

type SharedResults = NonNullable<
  ReturnType<typeof analysisStore<Promise<ESLint.LintResult[]>>>
>;

/**
 * Leaves out what ESLint says about rules this check does not have. A comment
 * such as `eslint-disable import/order` is meant for the project's own ESLint.
 */
function withoutOtherRules(
  results: ESLint.LintResult[],
  mode: ManagedConfigOptions["mode"],
): ESLint.LintResult[] {
  const checkId = ruleCheckId(mode);
  if (checkId === undefined) return results;
  const rules = managedRuleInventory(checkId);
  return results.map((result) => ({
    ...result,
    messages: result.messages.filter(
      ({ ruleId }) => ruleId === null || rules.has(ruleId),
    ),
  }));
}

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
    const results =
      store === undefined && !hasAnalysisSourceCapture()
        ? await super.lintFiles(patterns)
        : await this.#lintCaptured(paths, store);
    return withoutOtherRules(results, this.#mode);
  }

  async #lintCaptured(
    paths: readonly string[],
    store: SharedResults | undefined,
  ): Promise<ESLint.LintResult[]> {
    const root = await canonicalizeSnapshotRoot(this.#cwd);
    const livePaths = paths.filter(
      (path) => capturedSourceInput(root, path) === undefined,
    );
    const liveRegistry = await captureSnapshotRegistry(root, livePaths);
    const results: ESLint.LintResult[] = [];
    for (const path of new Set(paths)) {
      const registry = capturedSourceRegistry(root, [path]) ?? liveRegistry;
      if (registry.resolve(path) === undefined) continue;
      // Parser ownership alone remains live; only an explicit input view
      // supplies previously acquired bytes through the trusted boundary.
      const source = await readContainedFile(registry, path);
      results.push(...(await this.#lintSource(path, source, store)));
    }
    return results;
  }

  /** Complexity checks read the same results, so those are kept to share. */
  async #lintSource(
    path: string,
    source: string,
    store: SharedResults | undefined,
  ): Promise<ESLint.LintResult[]> {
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
      return structuredClone(await pending);
    } catch (error) {
      if (key !== undefined) store?.delete(key);
      throw new ManagedEslintFailure(path, error);
    }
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
      overrideConfig: [
        ...managedConfig(configOptions),
        // A comment that no managed rule needs may still be needed by the
        // project's own ESLint, so Swarm cannot call it unused.
        { linterOptions: { reportUnusedDisableDirectives: "off" } },
      ],
      fix: false,
      errorOnUnmatchedPattern: false,
      globInputPaths: false,
      ignore: false,
    },
    options.mode,
    analysisKey(configOptions),
  );
}
