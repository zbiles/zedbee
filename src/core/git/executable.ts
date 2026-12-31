import { constants } from "node:fs";
import { access, lstat, realpath, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { Environment } from "../../shared/settings/environment.js";
import { isContainedPath } from "../../shared/repository-path.js";

export interface ResolvedGitCommand {
  readonly executable: string;
  readonly path: string;
}

function pathValue(
  environment: Readonly<Record<string, string | undefined>>,
): string {
  const entry = Object.entries(environment).find(
    ([key]) => key.toLowerCase() === "path",
  );
  return entry?.[1] ?? "";
}

function containsNodeModulesBin(path: string): boolean {
  const components = path
    .split(/[\\/]+/u)
    .filter((component) => component !== "")
    .map((component) => component.toLowerCase());
  return components.some(
    (component, index) =>
      component === "node_modules" && components[index + 1] === ".bin",
  );
}

function executableNames(
  environment: Readonly<Record<string, string | undefined>>,
): readonly string[] {
  if (process.platform !== "win32") return ["git"];
  const configured = Object.entries(environment).find(
    ([key]) => key.toLowerCase() === "pathext",
  )?.[1];
  const extensions = (configured ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .filter((extension) => extension !== "")
    .map((extension) => extension.toLowerCase());
  return [...new Set(extensions)].map((extension) => `git${extension}`);
}

async function canonicalDirectory(path: string): Promise<string | undefined> {
  if (path === "" || !isAbsolute(path) || containsNodeModulesBin(path)) {
    return undefined;
  }
  try {
    const canonical = await realpath(path);
    return containsNodeModulesBin(canonical) ? undefined : canonical;
  } catch {
    return undefined;
  }
}

async function repositoryTrustRoot(path: string): Promise<string> {
  const start = await realpath(resolve(path));
  let current = start;
  while (true) {
    try {
      await lstat(join(current, ".git"));
      return current;
    } catch {
      const parent = dirname(current);
      if (parent === current) return start;
      current = parent;
    }
  }
}

async function trustedPathDirectories(
  canonicalRoot: string,
): Promise<string[]> {
  const candidates = await Promise.all(
    pathValue(Environment.current.variables)
      .split(delimiter)
      .map((entry) => canonicalDirectory(entry)),
  );
  const safeDirectories: string[] = [];
  for (const directory of candidates) {
    if (
      directory === undefined ||
      isContainedPath(canonicalRoot, directory) ||
      safeDirectories.includes(directory)
    ) {
      continue;
    }
    safeDirectories.push(directory);
  }
  return safeDirectories;
}

export async function resolveGitCommand(
  repositoryRoot: string,
): Promise<ResolvedGitCommand> {
  const canonicalRoot = await repositoryTrustRoot(repositoryRoot);
  const safeDirectories = await trustedPathDirectories(canonicalRoot);
  const names = executableNames(Environment.current.variables);

  for (const directory of safeDirectories) {
    for (const name of names) {
      const candidate = join(directory, name);
      try {
        const canonical = await realpath(candidate);
        const metadata = await stat(canonical);
        if (
          !metadata.isFile() ||
          containsNodeModulesBin(canonical) ||
          isContainedPath(canonicalRoot, canonical)
        ) {
          continue;
        }
        await access(
          canonical,
          process.platform === "win32" ? constants.F_OK : constants.X_OK,
        );
        return { executable: canonical, path: safeDirectories.join(delimiter) };
      } catch {
        // Continue to the next trusted PATH candidate.
      }
    }
  }
  throw new Error("No trusted Git executable is available.");
}

/** `git --literal-pathspecs commit` and its siblings pass these to hooks. */
const PATHSPEC_VARIABLES: ReadonlySet<string> = new Set([
  "git_literal_pathspecs",
  "git_glob_pathspecs",
  "git_noglob_pathspecs",
  "git_icase_pathspecs",
]);

export function commandEnvironment(
  safePath: string,
  overrides: Readonly<Record<string, string>> | undefined,
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {
    ...Environment.current.variables,
    ...(overrides ?? {}),
  };
  for (const key of Object.keys(environment)) {
    if (
      key.toLowerCase() === "path" ||
      key.toLowerCase() === "git_no_lazy_fetch" ||
      PATHSPEC_VARIABLES.has(key.toLowerCase())
    ) {
      delete environment[key];
    }
  }
  environment.PATH = safePath;
  environment.GIT_NO_LAZY_FETCH = "1";
  return environment;
}
