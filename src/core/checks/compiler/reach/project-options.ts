import { posix } from "node:path";
import { isRecord } from "../../../../shared/is-record.js";
import type { WorkspaceInspection } from "../../../project/types.js";
import { workspaceContainsFile } from "../../../project/workspace-owner.js";
import { canonicalWorkspaceConfig } from "../config/config-candidates.js";
import { fixedPart, jsxRuntimes, pathFrom, strings } from "./mentions.js";

/** One `paths` entry. Both parts can hold a `*`. */
interface Alias {
  readonly pattern: string;
  /** Repository paths. */
  readonly targets: readonly string[];
}

/** How a workspace's `tsconfig` files widen what its project loads. */
export interface ProjectOptions {
  /** What the project lists as its files, whether or not they are imported. */
  readonly included: ReadonlySet<string>;
  /** Other folders that the project can load any file from. */
  readonly folders: ReadonlySet<string>;
  /** Specifiers loaded without an import. */
  readonly packages: ReadonlySet<string>;
  /** Every `baseUrl`, as a repository path. */
  readonly bases: ReadonlySet<string>;
  readonly aliases: readonly Alias[];
}

type ProjectWorkspace = Pick<
  WorkspaceInspection,
  "relativeRoot" | "tsconfigPaths"
>;

interface ConfigFile {
  readonly path: string;
  readonly folder: string;
  readonly config: Record<string, unknown>;
  readonly compiler: Record<string, unknown>;
}

type ResolveRequest = (folder: string, request: string) => string | undefined;

const CONFIG_FOLDER = "${configDir}";

/** A reference can name a folder, or a config file that covers its folder. */
function referencedFolders(references: unknown): readonly string[] {
  if (!Array.isArray(references)) return [];
  return strings(
    references.map((item) => (isRecord(item) ? item.path : undefined)),
  ).map((path) => (path.endsWith(".json") ? posix.dirname(path) : path));
}

/** `*.d.ts` takes files from one folder, and not from the folders inside it. */
function includedPart(pattern: string): string {
  const folder = posix.dirname(pattern);
  return !/[*?]/u.test(folder) && posix.basename(pattern) !== "**"
    ? pattern
    : fixedPart(pattern);
}

function includedFolders(
  { path, folder, config }: ConfigFile,
  workspace: ProjectWorkspace,
  resolveRequest: ResolveRequest,
): readonly string[] {
  // Without a list, a project covers its own folder. A shared config that it
  // extends from elsewhere does not add the folder that config is in.
  const coversItsFolder =
    config.include === undefined &&
    config.files === undefined &&
    (path === canonicalWorkspaceConfig(workspace) ||
      workspaceContainsFile(workspace.relativeRoot, `${folder}/tsconfig.json`));
  return [
    ...strings([config.include, config.files]).map(includedPart),
    ...(coversItsFolder ? ["."] : []),
  ].flatMap((request) => resolveRequest(folder, request) ?? []);
}

function loadedFolders(
  { folder, config, compiler }: ConfigFile,
  resolveRequest: ResolveRequest,
): readonly string[] {
  const requests = strings([
    compiler.rootDirs,
    compiler.typeRoots,
    strings(compiler.types).filter((type) => type.startsWith(".")),
  ]).map(includedPart);
  return [...requests, ...referencedFolders(config.references)].flatMap(
    (request) => resolveRequest(folder, request) ?? [],
  );
}

function aliasesIn(
  { folder, compiler }: ConfigFile,
  bases: ReadonlySet<string>,
  resolveRequest: ResolveRequest,
): readonly Alias[] {
  if (!isRecord(compiler.paths)) return [];
  return Object.entries(compiler.paths).map(([pattern, requests]) => ({
    pattern,
    targets: strings(requests).flatMap((request) =>
      [folder, ...bases].flatMap((from) => resolveRequest(from, request) ?? []),
    ),
  }));
}

/**
 * Combines every config file the workspace reaches, as if each setting applied
 * to the whole project. An inherited setting that the workspace overrides is
 * kept as well, which can only widen the result.
 */
export function readProjectOptions(
  workspace: ProjectWorkspace,
  configs: ReadonlyMap<string, Record<string, unknown>>,
): ProjectOptions {
  const resolveRequest: ResolveRequest = (folder, request) =>
    request.startsWith(CONFIG_FOLDER)
      ? pathFrom(
          workspace.relativeRoot,
          `.${request.slice(CONFIG_FOLDER.length)}`,
        )
      : pathFrom(folder, request);
  const files: readonly ConfigFile[] = [...configs].map(([path, config]) => ({
    path,
    folder: posix.dirname(path),
    config,
    compiler: isRecord(config.compilerOptions) ? config.compilerOptions : {},
  }));
  const bases = new Set(
    files.flatMap(({ folder, compiler }) =>
      strings(compiler.baseUrl).flatMap(
        (request) => resolveRequest(folder, request) ?? [],
      ),
    ),
  );
  return {
    included: new Set(
      files.flatMap((file) => includedFolders(file, workspace, resolveRequest)),
    ),
    folders: new Set(
      files.flatMap((file) => loadedFolders(file, resolveRequest)),
    ),
    packages: new Set([
      "tslib",
      ...jsxRuntimes("react"),
      ...files.flatMap(({ compiler }) => [
        ...strings(compiler.types),
        ...strings(compiler.jsxImportSource).flatMap(jsxRuntimes),
      ]),
    ]),
    bases,
    aliases: files.flatMap((file) => aliasesIn(file, bases, resolveRequest)),
  };
}

/** What `*` stands for, "" without one, or undefined when it does not match. */
function matchAlias(pattern: string, specifier: string): string | undefined {
  const [start = "", end] = pattern.split("*");
  if (end === undefined) return specifier === pattern ? "" : undefined;
  return specifier.length >= start.length + end.length &&
    specifier.startsWith(start) &&
    specifier.endsWith(end)
    ? specifier.slice(start.length, specifier.length - end.length)
    : undefined;
}

/** Every repository path that the settings could give an import. */
export function configuredPaths(
  { aliases, bases }: ProjectOptions,
  specifier: string,
): readonly string[] {
  return [
    ...[...bases].flatMap((base) => pathFrom(base, specifier) ?? []),
    ...aliases.flatMap(({ pattern, targets }) => {
      const matched = matchAlias(pattern, specifier);
      return matched === undefined
        ? []
        : targets.map((target) =>
            posix.normalize(target.replace("*", () => matched)),
          );
    }),
  ];
}

/** Folders that the settings could use for any import from a package. */
export function foldersForPackage(
  { aliases, bases }: ProjectOptions,
  name: string,
): readonly string[] {
  return [
    ...[...bases].flatMap((base) => pathFrom(base, name) ?? []),
    ...aliases
      .filter(({ pattern }) => {
        const [start = "", end] = pattern.split("*");
        return (
          pattern === name ||
          start.startsWith(`${name}/`) ||
          (end !== undefined && name.startsWith(start))
        );
      })
      .flatMap(({ targets }) => targets.map(fixedPart)),
  ];
}
