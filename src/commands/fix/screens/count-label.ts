const PLURALS = {
  fix: "fixes",
  file: "files",
  warning: "warnings",
  blocking: "blocking",
  skipped: "skipped",
} as const;

export function countLabel(
  count: number,
  singular: keyof typeof PLURALS,
): string {
  return `${count} ${count === 1 ? singular : PLURALS[singular]}`;
}
