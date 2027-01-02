import type { ScanReport } from "#src/features/reports/index.js";

/**
 * Render the network disclosure sentence for a single disclosure, without any
 * leading marker. Callers that show a marker (the dashboard and the Ink
 * disclosure line prefix it with "↗ ") add it themselves.
 */
export function networkDisclosureSentence(
  disclosure: ScanReport["networkDisclosures"][number],
): string {
  return `${disclosure.checkId} sent ${disclosure.metadata.join(", ")} to ${disclosure.services.join(", ")}.`;
}
