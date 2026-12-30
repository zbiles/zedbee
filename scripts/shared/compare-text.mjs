/** Order text by code unit, so generated files never depend on the locale. */
export function compareText(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
