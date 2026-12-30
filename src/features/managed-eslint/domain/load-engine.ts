import { isFileNotFound } from "../../../shared/path-errors.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { ESLint } from "eslint";
import { realpath, stat } from "node:fs/promises";
import { MANAGED_SOURCE_PATH } from "../../../core/project/source-paths.js";
import { isAbsolute, resolve } from "node:path";
import {
  hasEmptyOrDotSegment,
  isContainedPath,
} from "../../../shared/repository-path.js";
import { managedConfig, type ManagedConfigOptions } from "./managed-config.js";
import { ManagedEslintFailure } from "../../../core/checks/failures/eslint-failure.js";
import {
  analysisKey,
  analysisStore,
} from "../../../core/findings/analysis-reuse.js";
import { canonicalizeSnapshotRoot } from "../../../core/project/snapshot-root.js";
import { readContainedFile } from "../../../core/project/read-contained-file.js";
import { captureSnapshotRegistry } from "../../../core/project/capture-snapshot-registry.js";
import {
  capturedSourceInput,
  capturedSourceRegistry,
  hasAnalysisSourceCapture,
} from "../../../core/project/source-capture.js";

export interface ManagedEslintOptions extends ManagedConfigOptions {
  readonly cwd: string;
}

const windowsDrivePath = /^[A-Za-z]:/u;

function invalidInspectorPath(path: string): Error {
  return new Error(`Invalid inspector source path: ${JSON.stringify(path)}`);
}

async function assertInspectorPath(
  cwd: string,
  path: string,
  canonicalRoot: () => Promise<string>,
): Promise<void> {
  const segments = path.split("/");
  const target = resolve(cwd, ...segments);
  if (
    path.length === 0 ||
    path.includes("\\") ||
    isAbsolute(path) ||
    windowsDrivePath.test(path) ||
    hasEmptyOrDotSegment(path) ||
    !isContainedPath(cwd, target) ||
    !MANAGED_SOURCE_PATH.test(path)
  ) {
    throw invalidInspectorPath(path);
  }

  const captured = capturedSourceInput(cwd, path);
  if (captured !== undefined) {
    if (captured.entry !== undefined && captured.entry.targetKind !== "file") {
      throw invalidInspectorPath(path);
    }
    return;
  }
  try {
    const [root, canonicalTarget] = await Promise.all([
      canonicalRoot(),
      realpath(target),
    ]);
    if (!isContainedPath(root, canonicalTarget)) {
      throw invalidInspectorPath(path);
    }
    const targetStats = await stat(canonicalTarget);
    if (!targetStats.isFile()) {
      throw invalidInspectorPath(path);
    }
  } catch (error) {
    if (!isFileNotFound(error)) throw error;
  }
}

/** Checks paths in parallel batches; the earliest bad path decides the error. */
async function assertInspectorPaths(
  cwd: string,
  paths: readonly string[],
): Promise<void> {
  let rootPromise: Promise<string> | undefined;
  const canonicalRoot = (): Promise<string> => (rootPromise ??= realpath(cwd));
  for (
    let start = 0;
    start < paths.length;
    start += LIMITS.concurrency.fileReads
  ) {
    const settled = await Promise.allSettled(
      paths
        .slice(start, start + LIMITS.concurrency.fileReads)
        .map((path) => assertInspectorPath(cwd, path, canonicalRoot)),
    );
    for (const result of settled)
      if (result.status === "rejected") throw result.reason;
  }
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
