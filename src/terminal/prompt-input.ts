import {
  isSgrMouseReport,
  pageScrollStep,
  parseSgrWheelDelta,
} from "./viewport-model.js";

/** Ctrl+C, as either the raw character or a parsed key. */
export function isInterruptInput(
  input: string,
  key: Readonly<{ ctrl?: boolean }>,
): boolean {
  return (
    input === "\u0003" || (key.ctrl === true && input.toLowerCase() === "c")
  );
}

export function isCancellationInput(
  input: string,
  key: Readonly<{ ctrl?: boolean; escape?: boolean }>,
): boolean {
  return isInterruptInput(input, key) || key.escape === true;
}

/**
 * How far the wheel and page keys scroll. Undefined means the input is for
 * something else; zero is a mouse report that does not scroll.
 */
export function viewportScrollDelta(
  input: string,
  key: Readonly<{ pageUp?: boolean; pageDown?: boolean }>,
  visibleHeight: number,
): number | undefined {
  if (isSgrMouseReport(input)) return parseSgrWheelDelta(input);
  if (key.pageUp || key.pageDown) {
    return (key.pageDown ? 1 : -1) * pageScrollStep(visibleHeight);
  }
  return undefined;
}
