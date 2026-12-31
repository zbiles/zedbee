import type { ScanHookName } from "../contract/scan-hook-names.js";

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
 * Finds this checkout's starter, or another checkout's when this is a new
 * worktree. Plain shell, because no package may be installed here yet.
 */
function findStarter(folder: string): string {
  const path = shellQuote(startPath(folder));
  const place = folder === "." ? "this repository" : folder;
  const messages = [
    `Zedbee could not start: it is not installed in ${place}.`,
    "Restore this checkout's dependencies using the repository's package-manager instructions.",
    "No scan ran.",
  ]
    .map(shellQuote)
    .join(" ");
  const elsewhere = `$(git worktree list --porcelain | sed -n 's/^worktree //p' | while IFS= read -r root; do if [ -r "$root/"${path} ]; then printf '%s' "$root/"${path}; break; fi; done)`;
  return `{ start=${path}; [ -r "$start" ] || start="${elsewhere}"; [ -r "$start" ] || { printf '%s\\n' ${messages} >&2; exit 2; }; }`;
}

function scanCommand(folder: string, hookName: ScanHookName): string {
  return `${GIT_ROOT}${findStarter(folder)} && node "$start" ${shellQuote(folder)} scan --hook-invocation${hookName === "pre-merge-commit" ? " --merge" : ""})`;
}

function preflightCommand(folder: string): string {
  const ready = `[ -r ${shellQuote(startPath(folder))} ] && [ ! -e "$(git rev-parse --git-dir)/zedbee-install.json" ]`;
  return `${GIT_ROOT}{ { ${ready}; } || { ${findStarter(folder)} && node "$start" ${shellQuote(folder)}; }; })`;
}

export function installedHookCommand(
  cliPath: string,
  hookName: ScanHookName = "pre-commit",
): string {
  return scanCommand(installationFolder(cliPath), hookName);
}

/** Finishes a new worktree's packages before other hook commands need them. */
export function installedHookPreflight(cliPath: string): string {
  return `${preflightCommand(installationFolder(cliPath))} || exit $?`;
}

interface GeneratedHookLine {
  readonly kind: "scan" | "preflight";
  readonly hookName: ScanHookName;
}

const QUOTED = String.raw`'(?:[^']|'\\'')*'`;
const EARLIER_ROOT = String.raw`\(cd "\$\(git rev-parse --show-toplevel\)" && `;
const EARLIER_GUARD = String.raw`\{ if \[ ! -f ${QUOTED} \](?: \|\| \[ ! -r ${QUOTED} \])?; then printf ${QUOTED}(?: ${QUOTED})+ >&2;(?: if \[ -f ${QUOTED} \]; then printf ${QUOTED} ${QUOTED} >&2; fi;)? exit 2; fi; \}`;
const EARLIER_SCAN = String.raw`node ${QUOTED} scan --hook-invocation(?: --merge)?`;
const EARLIER_START = String.raw`if \[ -r ${QUOTED} \]; then node ${QUOTED} ${QUOTED} scan --hook-invocation(?: --merge)?; else ${EARLIER_SCAN}; fi`;

/** Whole lines that releases before this one generated. */
const EARLIER_SCANS = [
  /^npx --no-install zedbee scan(?: --hook-invocation)?(?: --merge)?$/u,
  new RegExp(`^${EARLIER_SCAN}$`, "u"),
  new RegExp(
    `^${EARLIER_ROOT}(?:${EARLIER_GUARD} && )?(?:${EARLIER_SCAN}|${EARLIER_START})\\)$`,
    "u",
  ),
];

const EARLIER_PREFLIGHT = new RegExp(
  `^${EARLIER_ROOT}${EARLIER_GUARD}\\)$`,
  "u",
);

/** The folder a current generated line starts, whatever else the line does. */
function startedFolder(line: string): string | undefined {
  return / && node "\$start" '((?:[^']|'\\'')*)'(?: scan |; \})/u
    .exec(line)?.[1]
    ?.replaceAll("'\\''", "'");
}

/**
 * Recognizes a whole line any release of Swarm generated, so setup can replace
 * it. Extra arguments or commands make a line the project's own.
 */
export function generatedHookLine(line: string): GeneratedHookLine | undefined {
  const text = line.trim().replace(/ \|\| exit \$\?$/u, "");
  const hookName = / --merge(?:; fi)?\)?$/u.test(text)
    ? "pre-merge-commit"
    : "pre-commit";
  const folder = startedFolder(text);
  if (folder !== undefined) {
    if (text === scanCommand(folder, hookName))
      return { kind: "scan", hookName };
    return text === preflightCommand(folder)
      ? { kind: "preflight", hookName }
      : undefined;
  }
  if (!text.startsWith("npx ") && !text.includes(`${PACKAGE}/`))
    return undefined;
  if (EARLIER_SCANS.some((pattern) => pattern.test(text)))
    return { kind: "scan", hookName };
  return EARLIER_PREFLIGHT.test(text)
    ? { kind: "preflight", hookName }
    : undefined;
}

/** The CLI a current generated scan command starts; undefined for any other. */
export function generatedCliPath(command: string): string | undefined {
  const folder = startedFolder(command);
  if (folder === undefined || generatedHookLine(command)?.kind !== "scan")
    return undefined;
  return `./${folder === "." ? "" : `${folder}/`}${PACKAGE}/dist/cli.js`;
}
