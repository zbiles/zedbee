import {
  networkDisclosureSentence,
  type ScanReport,
} from "../../reports/index.js";

export function networkDisclosureLine(
  disclosure: ScanReport["networkDisclosures"][number],
): string {
  return `↗ ${networkDisclosureSentence(disclosure)}`;
}
