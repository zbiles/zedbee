import { compareCodeUnits } from "../../../shared/compare.js";
import { sanitizeDependencyInputManifest } from "../../../core/checks/cache/dependency-inputs.js";
import type { DependencyInputManifest } from "../../../core/checks/contract/dependency-manifest.js";

/** One manifest for both sides; undefined when a side is uncached or they disagree. */
export function mergeDependencyInputs(
  manifests: (DependencyInputManifest | undefined)[],
): DependencyInputManifest | undefined {
  const complete = manifests.filter(
    (item): item is DependencyInputManifest => item !== undefined,
  );
  if (complete.length !== manifests.length) return undefined;
  const roots = complete[0]!.roots;
  const probes = new Map<string, DependencyInputManifest["probes"][number]>();
  for (const manifest of complete) {
    if (manifest.roots !== roots) return undefined;
    for (const probe of manifest.probes) {
      const key = `${probe.path}:${probe.kind === "directory" ? "listing" : "entry"}`;
      const previous = probes.get(key);
      if (
        previous !== undefined &&
        JSON.stringify(previous) !== JSON.stringify(probe)
      )
        return undefined;
      probes.set(key, probe);
    }
  }
  try {
    return sanitizeDependencyInputManifest({
      version: 1,
      roots,
      probes: [...probes.values()].sort((a, b) =>
        compareCodeUnits(`${a.path}:${a.kind}`, `${b.path}:${b.kind}`),
      ),
    });
  } catch {
    /* Bounded unsupported metadata remains uncached. */
    return undefined;
  }
}
