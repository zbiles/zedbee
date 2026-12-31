import { generatedHookLine } from "../installed-command.js";

/**
 * A shell hook ends with its last command's result. Adding a scan after the
 * project's commands would replace that result, so stop on a failure first.
 */
const KEEP_EARLIER_FAILURE = "(exit $?) || exit $?";

function isCommand(line: string): boolean {
  const text = line.trim();
  return text !== "" && !text.startsWith("#");
}

function isExit(line: string): boolean {
  return /^exit(?:[\s;]|$)/u.test(line.trim());
}

function passesOnLastResult(line: string): boolean {
  return /^exit(?:\s+"?\$\?"?)?\s*;?\s*(?:#.*)?$/u.test(line.trim());
}

/** `|| exit` passes on a failure, so only an exit that may report success counts. */
function mayExitWithSuccess(line: string): boolean {
  const command = line
    .replace(/(?:^|\s)#.*$/u, "")
    .replace(/\|\|\s*exit(?=\s*(?:$|[;)}&|]))/gu, "");
  return /(?:^|[;&|({]|\bthen|\belse|\bdo)\s*exit(?:\s+0)?\s*(?:$|[;)}&|])/u.test(
    command,
  );
}

const BLOCK_STARTS: Readonly<Record<string, RegExp>> = {
  fi: /^if\b/u,
  esac: /^case\b/u,
  done: /^(?:for|while|until)\b/u,
  "}": /\{\s*$/u,
};

/** Whether the last statement can end the hook before anything after it runs. */
function lastStatementMayEndHook(lines: readonly string[]): boolean {
  const commands = lines.filter(isCommand);
  const last = commands.at(-1);
  if (last === undefined) return false;
  const blockStart =
    BLOCK_STARTS[/^(?:fi|esac|done|\})/u.exec(last)?.[0] ?? ""];
  const start =
    blockStart === undefined
      ? commands.length - 1
      : commands.findLastIndex((line) => blockStart.test(line));
  return commands
    .slice(Math.max(0, start))
    .some(
      (line) =>
        /(?:^|[;&|)]|\bthen|\belse)\s*exec\s+[^\s<>\d]/u.test(line) ||
        mayExitWithSuccess(line),
    );
}

function afterShebang(lines: readonly string[]): number {
  return lines[0]?.startsWith("#!") ? 1 : 0;
}

/** Where a new scan goes: after the project's commands, but still reachable. */
export function scanInsertionIndex(lines: readonly string[]): number {
  const last = lines.findLastIndex(isCommand);
  if (last !== -1 && isExit(lines[last]!)) return last;
  return lines.findLastIndex((line) => line.trim() !== "") + 1;
}

/** Puts the generated scan where it runs and cannot hide an earlier failure. */
export function placeScan(source: string): string {
  const lines = source
    .split("\n")
    .filter((line) => line.trim() !== KEEP_EARLIER_FAILURE);
  const scan = lines.findIndex(
    (line) => generatedHookLine(line)?.kind === "scan",
  );
  if (scan === -1) return source;
  const before = lines.slice(0, scan);
  if (lastStatementMayEndHook(before)) {
    const [line] = lines.splice(scan, 1);
    lines.splice(afterShebang(lines), 0, line!);
    return lines.join("\n");
  }
  const hasEarlierCommand = before.some(
    (line) => isCommand(line) && generatedHookLine(line)?.kind !== "preflight",
  );
  const next = lines.slice(scan + 1).find(isCommand);
  if (hasEarlierCommand && (next === undefined || passesOnLastResult(next)))
    lines.splice(scan, 0, KEEP_EARLIER_FAILURE);
  return lines.join("\n");
}

/** The line, counted from 1, where a hook may succeed before its scan runs. */
export function exitBeforeScan(source: string): number | undefined {
  const lines = source.split("\n");
  const scan = lines.findIndex(
    (line) => generatedHookLine(line)?.kind === "scan",
  );
  const exit = lines
    .slice(0, Math.max(0, scan))
    .findIndex(
      (line) =>
        generatedHookLine(line) === undefined && mayExitWithSuccess(line),
    );
  return exit === -1 ? undefined : exit + 1;
}
