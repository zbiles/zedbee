import type { ScanHookName } from "./command.js";

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

const GIT_ROOT = '(cd "$(git rev-parse --show-toplevel)" && ';
const PACKAGE = "node_modules/zedbee";

/** The folder that holds node_modules/zedbee, relative to the repository. */
function installationFolder(cliPath: string): string {
  const folder = cliPath
    .slice(0, cliPath.indexOf(`/${PACKAGE}/`))
    .replace(/^\.\/?/u, "");
  return folder === "" ? "." : folder;
}

function startPath(folder: string): string {
  return `${folder === "." ? "" : `${folder}/`}${PACKAGE}/dist/checkout/start.mjs`;
}

/**
 * Finds this checkout's starter, or the main checkout's when this is a new
 * worktree. Plain shell, because no package may be installed here yet.
 */
function findStarter(folder: string): string {
  const path = shellQuote(startPath(folder));
  const messages = [
    `Zedbee could not start: it is not installed in ${folder}.`,
    "Restore this checkout's dependencies using the repository's package-manager instructions.",
    "No scan ran.",
  ]
    .map(shellQuote)
    .join(" ");
  return `{ start=${path}; [ -r "$start" ] || start="$(git rev-parse --git-common-dir)/../"${path}; [ -r "$start" ] || { printf '%s\\n' ${messages} >&2; exit 2; }; }`;
}

export function installedHookCommand(
  cliPath: string,
  hookName: ScanHookName = "pre-commit",
): string {
  const folder = installationFolder(cliPath);
  return `${GIT_ROOT}${findStarter(folder)} && node "$start" ${shellQuote(folder)} scan --hook-invocation${hookName === "pre-merge-commit" ? " --merge" : ""})`;
}

/** Installs a new worktree's packages before other hook commands need them. */
export function installedHookPreflight(cliPath: string): string {
  const folder = installationFolder(cliPath);
  return `${GIT_ROOT}{ [ -r ${shellQuote(startPath(folder))} ] || { ${findStarter(folder)} && node "$start" ${shellQuote(folder)}; }; }) || exit $?`;
}

export interface GeneratedHookLine {
  readonly kind: "scan" | "preflight";
  readonly hookName: ScanHookName;
}

/**
 * Recognizes a line any release of Swarm generated, so setup can replace it.
 * Extra arguments or commands make a line the project's own.
 */
export function generatedHookLine(line: string): GeneratedHookLine | undefined {
  const text = line.trim().replace(/ \|\| exit \$\?$/u, "");
  const scan = / scan --hook-invocation( --merge)?(?:; fi)?\)?$/u.exec(text);
  const hookName = scan?.[1] === undefined ? "pre-commit" : "pre-merge-commit";
  if (
    /^npx --no-install zedbee scan(?: --hook-invocation)?(?: --merge)?$/u.test(
      text,
    )
  )
    return {
      kind: "scan",
      hookName: text.endsWith(" --merge") ? "pre-merge-commit" : "pre-commit",
    };
  if (!text.includes(`${PACKAGE}/`)) return undefined;
  if (scan !== null && (text.startsWith(GIT_ROOT) || text.startsWith("node '")))
    return { kind: "scan", hookName };
  return text.startsWith(`${GIT_ROOT}{ `) &&
    / exit 2; (?:\}|fi); \}/u.test(text)
    ? { kind: "preflight", hookName }
    : undefined;
}

/** The CLI a current generated scan command starts; undefined for any other. */
export function generatedCliPath(command: string): string | undefined {
  const folder =
    / && node "\$start" '((?:[^']|'\\'')*)' scan --hook-invocation(?: --merge)?\)$/u
      .exec(command)?.[1]
      ?.replaceAll("'\\''", "'");
  return folder === undefined
    ? undefined
    : `./${folder === "." ? "" : `${folder}/`}${PACKAGE}/dist/cli.js`;
}
