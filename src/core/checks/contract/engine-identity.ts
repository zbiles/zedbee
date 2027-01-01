import {
  managedHooksRevision,
  managedHooksProvenanceSha256,
} from "../../configuration/react-hooks/managed-hooks-identity.js";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { managedKnipEntry } from "./managed-knip.js";
import {
  type CacheableObservationCheckId,
  isCacheableObservationCheck,
} from "./metadata.js";

type InstalledPackageVersionReader = (
  packageName: string,
) => string | undefined;

interface EngineIdentityMetadata {
  readonly packages: readonly string[];
  readonly revision?: string;
}

const ENGINE_IDENTITY_METADATA = Object.freeze({
  deadCode: Object.freeze({
    packages: Object.freeze([
      "knip",
      "typescript",
      "@napi-rs/wasm-runtime",
      "@tybys/wasm-util",
      "@emnapi/core",
      "@emnapi/runtime",
      "prettier",
    ]),
    revision: "knip-snapshot-wasi-11.24.2-07f08138-v12-installed-aliases",
  }),
  lint: Object.freeze({
    packages: Object.freeze(["eslint", "typescript-eslint", "typescript"]),
    revision:
      "captured-inputs-v4-consumer-isolated-programs+project-relative-probes-v1+comparison-capacity-v1+diagnostic-privacy-v1+comparison-context-v1+changed-lint-scope-v1+managed-rules-only-v1+known-globals-v1+next-environment-v1+shifted-lines-v1+linked-and-installed-paths-v1",
  }),
  types: Object.freeze({
    packages: Object.freeze(["typescript"]),
    revision:
      "captured-inputs-v5-consumer-isolated-programs+project-relative-probes-v1+comparison-capacity-v1+diagnostic-privacy-v1+comparison-context-v1+affected-diagnostics-v1+next-environment-v1+shifted-lines-v1+one-per-problem-v1+linked-and-installed-paths-v1",
  }),
  cyclomaticComplexity: Object.freeze({
    packages: Object.freeze(["eslint", "typescript-eslint", "typescript"]),
    revision: "complexity-v11-python-with-blocks",
  }),
  readabilityComplexity: Object.freeze({
    packages: Object.freeze(["eslint", "typescript-eslint", "typescript"]),
    revision: "zedbee-readability-v11-python-with-blocks",
  }),
  structuralSecurity: Object.freeze({
    packages: Object.freeze(["@ast-grep/napi", "typescript"]),
    revision: "zedbee-structural-rules-v5",
  }),
  duplication: Object.freeze({
    packages: Object.freeze(["jscpd", "typescript"]),
    revision:
      "zedbee-clone-normalization-v3-occurrences+without-imports-v1+names-copy-v1",
  }),
  dependencyArchitecture: Object.freeze({
    packages: Object.freeze(["dependency-cruiser", "typescript"]),
    revision: "zedbee-rules-v4-installed-aliases",
  }),
  reactCorrectness: Object.freeze({
    packages: Object.freeze([
      "eslint",
      "typescript-eslint",
      "typescript",
      "eslint-plugin-react",
      "eslint-plugin-react-hooks",
      "semver",
    ]),
    revision: `zedbee-react-calibration-v3-source-moves+changed-local-files-v1+diagnostic-privacy-v1+managed-rules-only-v1+renderer-props-v1+hooks-messages-v1+${managedHooksRevision}:${managedHooksProvenanceSha256}`,
  }),
  reactAccessibility: Object.freeze({
    packages: Object.freeze([
      "eslint",
      "typescript-eslint",
      "typescript",
      "eslint-plugin-jsx-a11y",
    ]),
    revision:
      "diagnostic-privacy-v1+focusable-separator-v2+changed-local-files-v1+managed-rules-only-v1",
  }),
}) satisfies Readonly<
  Record<CacheableObservationCheckId, EngineIdentityMetadata>
>;

function versionFromManifest(
  packageName: string,
  manifestPath: string,
): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("name" in parsed) ||
      parsed.name !== packageName ||
      !("version" in parsed) ||
      typeof parsed.version !== "string" ||
      parsed.version.trim() === ""
    ) {
      return undefined;
    }
    return parsed.version;
  } catch {
    return undefined;
  }
}

export function readInstalledPackageVersion(
  packageName: string,
): string | undefined {
  if (packageName === "knip")
    return versionFromManifest(
      packageName,
      fileURLToPath(new URL("../package.json", managedKnipEntry)),
    );
  try {
    const direct = import.meta.resolve(`${packageName}/package.json`);
    const version = versionFromManifest(packageName, fileURLToPath(direct));
    if (version !== undefined) return version;
  } catch {
    // Some packages do not export package.json; locate it from their entry.
  }

  try {
    let directory = dirname(fileURLToPath(import.meta.resolve(packageName)));
    while (true) {
      const version = versionFromManifest(
        packageName,
        join(directory, "package.json"),
      );
      if (version !== undefined) return version;
      const parent = dirname(directory);
      if (parent === directory) return undefined;
      directory = parent;
    }
  } catch {
    return undefined;
  }
}

export function createObservationCacheEngineIdentityResolver(
  readVersion: InstalledPackageVersionReader,
): (checkId: string) => string | undefined {
  return (checkId) => {
    if (!isCacheableObservationCheck(checkId)) return undefined;
    const metadata = ENGINE_IDENTITY_METADATA[checkId];
    const identities: string[] = [];
    for (const packageName of metadata.packages) {
      const version = readVersion(packageName);
      if (version === undefined) return undefined;
      identities.push(`${packageName}@${version}`);
    }
    if ("revision" in metadata) identities.push(metadata.revision);
    return identities.join("+");
  };
}

const installedEngineIdentity = createObservationCacheEngineIdentityResolver(
  readInstalledPackageVersion,
);

export function observationCacheEngineIdentity(
  checkId: string,
): string | undefined {
  return installedEngineIdentity(checkId);
}
