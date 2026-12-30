import { networkDisclosureSentence } from "../../reports/sections/network-disclosure.js";
import type { ScanReport } from "../../scan/report.js";

export function networkDisclosureLine(
  disclosure: ScanReport["networkDisclosures"][number],
): string {
  return `↗ ${networkDisclosureSentence(disclosure)}`;
}
