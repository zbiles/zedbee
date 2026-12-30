/** The noun form for a count: "1 file", "2 files", "2 fixes". */
export function countNoun(
  count: number,
  singular: string,
  plural = `${singular}s`,
): string {
  return count === 1 ? singular : plural;
}

export function countLabel(
  count: number,
  singular: string,
  plural?: string,
): string {
  return `${count} ${countNoun(count, singular, plural)}`;
}
