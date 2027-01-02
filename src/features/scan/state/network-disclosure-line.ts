import type { ScanReport } from "#src/features/reports/index.js";
import { networkDisclosureSentence } from "../domain/report/sections/network-disclosure.js";

export function networkDisclosureLine(
  disclosure: ScanReport["networkDisclosures"][number],
): string {
  return `↗ ${networkDisclosureSentence(disclosure)}`;
}
