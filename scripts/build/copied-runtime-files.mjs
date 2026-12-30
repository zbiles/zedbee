export const RESOLVER_SOURCE = "assets/oxc-resolver/resolver.wasm";
export const RESOLVER_SHA256 =
  "07f08138508b5b5832874cd5218ee1b7ac4ee987e01fbdc1a825512d380658b9";

function sameNames(sourceDirectory, outputDirectory, names) {
  return names.map((name) => ({
    source: `${sourceDirectory}/${name}`,
    output: `${outputDirectory}/${name}`,
  }));
}

/**
 * Files the build copies into dist as they are. The package allowlist reads the
 * same list, so a file added here is both built and shipped.
 */
export const COPIED_RUNTIME_FILES = Object.freeze([
  ...sameNames("src/checkout", "dist/checkout", [
    "start.mjs",
    "install-record.mjs",
    "worktree-packages.mjs",
    "worktree-packages.d.mts",
  ]),
  ...sameNames("src/features/init/data", "dist/features/init/data", [
    "install-dependency.mjs",
    "install-dependency.d.mts",
  ]),
  {
    source: RESOLVER_SOURCE,
    output: "dist/features/dead-code/data/resolver.wasm",
  },
  {
    source: "assets/oxc-resolver/LICENSE",
    output: "dist/features/dead-code/data/resolver.LICENSE",
  },
  {
    source: "assets/oxc-resolver/provenance.json",
    output: "dist/features/dead-code/data/resolver.provenance.json",
  },
]);
