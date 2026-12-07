/** A dispatch-owned batch, shared by all checks and never reused across scans. */
export function createPythonBatch<T>(
  analyze: (side: "baseline" | "target") => Promise<T>,
): () => Promise<{ baseline: T; target: T }> {
  let pending: Promise<{ baseline: T; target: T }> | undefined;
  return () =>
    (pending ??= (async () => {
      // Both sides must settle before the installation's temporary files can be removed.
      const [baseline, target] = await Promise.allSettled([
        analyze("baseline"),
        analyze("target"),
      ]);
      if (baseline.status === "rejected") throw baseline.reason;
      if (target.status === "rejected") throw target.reason;
      return { baseline: baseline.value, target: target.value };
    })());
}
