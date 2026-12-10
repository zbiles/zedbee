/** Measured on one host: simple synthetic TS projects (10–2,000 files) took
 * roughly 1–6s; a larger multi-workspace project took 27–47s across runs.
 * Hardware, source complexity, configuration and cache state vary widely.
 * These are references, not promises for another repository or machine. */
export function coldScanReference(workload: "simple" | "multi"): string {
  return workload === "simple"
    ? "Cold scans of simple TypeScript examples took a few seconds. This scan may differ."
    : "Allow about 25–50s for a cold scan. A large multi-workspace TypeScript project took that long in testing. Cache hits can finish sooner.";
}
