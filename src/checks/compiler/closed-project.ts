import { LIMITS } from "../../settings/limits.js";
import type * as Typescript from "typescript";
import pLimit from "p-limit";
import { parse, type ParseError } from "jsonc-parser";
import { captureSnapshotRegistry } from "../../project/capture-snapshot-registry.js";
import { readContainedFile } from "../../project/read-contained-file.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../project/types.js";
import { isRecord } from "../../shared/is-record.js";

const proofs = new WeakMap<
  RepositoryInspection,
  WeakMap<WorkspaceInspection, Promise<boolean>>
>();

const acquireProof = pLimit(4);

/** A deliberately narrow proof. Anything beyond a self-contained module-only
 * project retains broad compiler coverage. This is not an import-graph guess. */
export function isClosedCompilerProject(
  inspection: RepositoryInspection,
  workspace: WorkspaceInspection,
): Promise<boolean> {
  let entries = proofs.get(inspection);
  if (entries === undefined) {
    entries = new WeakMap();
    proofs.set(inspection, entries);
  }
  let proof = entries.get(workspace);
  if (proof === undefined) {
    proof = acquireProof(() => proveClosedProject(inspection, workspace));
    entries.set(workspace, proof);
  }
  return proof;
}

async function proveClosedProject(
  inspection: RepositoryInspection,
  workspace: WorkspaceInspection,
): Promise<boolean> {
  const prefix =
    workspace.relativeRoot === "." ? "" : `${workspace.relativeRoot}/`;
  if (
    workspace.sourceFiles.length > 500 ||
    workspace.tsconfigPaths.length !== 1 ||
    workspace.tsconfigPaths[0] !== `${prefix}tsconfig.json`
  )
    return false;
  try {
    const registry = await captureSnapshotRegistry(inspection.snapshotRoot, [
      ...workspace.sourceFiles,
      ...workspace.tsconfigPaths,
    ]);
    if (registry.entries().some((entry) => entry.kind === "symlink"))
      return false;
    const errors: ParseError[] = [];
    const config: unknown = parse(
      await readContainedFile(registry, workspace.tsconfigPaths[0]!, {
        maxBytes: LIMITS.compilerProof.configBytes,
      }),
      errors,
      { allowTrailingComma: true },
    );
    if (errors.length > 0) return false;
    const ts = await import("typescript");
    if (!isClosedTsconfig(ts, config, inspection.snapshotRoot)) return false;
    let bytes = 0;
    for (const path of workspace.sourceFiles) {
      if (
        !path.startsWith(`${prefix}src/`) ||
        !/\.[cm]?ts$/u.test(path) ||
        /\.d\.[cm]?ts$/u.test(path)
      )
        return false;
      const source = await readContainedFile(registry, path, {
        maxBytes: Math.min(
          LIMITS.compilerProof.sourceBytes,
          Math.floor((LIMITS.compilerProof.totalBytes - bytes) / 2),
        ),
      });
      bytes += source.length * 2;
      if (!isClosedSourceFile(ts, path, source)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

const CLOSED_COMPILER_OPTIONS: readonly string[] = [
  "strict",
  "types",
  "target",
  "module",
  "lib",
  "noEmit",
  "skipLibCheck",
];

function isClosedTsconfig(
  ts: typeof Typescript,
  config: unknown,
  snapshotRoot: string,
): boolean {
  if (
    !isRecord(config) ||
    Object.keys(config).some(
      (key) => !["compilerOptions", "include"].includes(key),
    ) ||
    JSON.stringify(config.include) !== '["src"]'
  )
    return false;
  const options = config.compilerOptions;
  return (
    isRecord(options) &&
    JSON.stringify(options.types) === "[]" &&
    Object.keys(options).every((key) =>
      CLOSED_COMPILER_OPTIONS.includes(key),
    ) &&
    ts.convertCompilerOptionsFromJson(options, snapshotRoot).errors.length === 0
  );
}

function isClosedSourceFile(
  ts: typeof Typescript,
  path: string,
  source: string,
): boolean {
  const pre = ts.preProcessFile(source, true, true);
  if (
    pre.importedFiles.length > 0 ||
    pre.referencedFiles.length > 0 ||
    pre.typeReferenceDirectives.length > 0 ||
    pre.libReferenceDirectives.length > 0
  )
    return false;
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  if (!ts.isExternalModule(tree)) return false;
  let safe = true;
  const visit = (node: Typescript.Node): void => {
    if (
      ts.isModuleDeclaration(node) ||
      ts.isCallExpression(node) ||
      ts.isImportTypeNode(node) ||
      ts.isImportDeclaration(node) ||
      ts.isImportEqualsDeclaration(node) ||
      (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined)
    )
      safe = false;
    if (safe) ts.forEachChild(node, visit);
  };
  visit(tree);
  return safe;
}
