/** A width the terminal really reported. */
export function positiveTerminalWidth(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value > 0
    ? value
    : undefined;
}

export function normalizeTerminalWidth(value: unknown): number {
  return positiveTerminalWidth(value) ?? 80;
}
