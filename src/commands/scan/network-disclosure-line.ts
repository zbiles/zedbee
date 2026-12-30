import {
  networkDisclosureSentence,
  type ScanReport,
} from "../../features/reports/index.js";

export function networkDisclosureLine(
  disclosure: ScanReport["networkDisclosures"][number],
): string {
  return `↗ ${networkDisclosureSentence(disclosure)}`;
}
