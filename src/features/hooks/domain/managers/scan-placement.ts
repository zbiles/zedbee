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

/** Whether the last statement hands the hook over to another program. */
function endsInExec(lines: readonly string[]): boolean {
  const commands = lines.filter(isCommand);
  const last = commands.at(-1);
  if (last === undefined) return false;
  const start = /^(?:fi|esac)\b/u.test(last)
    ? commands.findLastIndex((line) => /^(?:if|case)\b/u.test(line))
    : commands.length - 1;
  return commands
    .slice(Math.max(0, start))
    .some((line) =>
      /(?:^|[;&|)]|\bthen|\belse)\s*exec\s+[^\s<>\d]/u.test(line),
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
  if (endsInExec(before)) {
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
