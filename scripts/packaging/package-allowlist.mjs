import { COPIED_RUNTIME_FILES } from "../build/copied-runtime-files.mjs";
import { HOOKS_OUTPUT, hookAssetFiles } from "../build/managed-react-hooks.mjs";
import { readJson } from "../shared/json-file.mjs";
import { BUNDLED_FILES } from "./bundled-inventory.mjs";
import { VENDORED_FILES } from "./vendored-inventory.mjs";

const reviewedOverrides = readJson(
  new URL("../../licenses/reviewed-overrides.json", import.meta.url),
);
export const REVIEWED_OVERRIDE_TEXTS = Object.freeze(
  [
    ...new Set(
      reviewedOverrides.overrides.map((override) => override.textFile),
    ),
  ].sort(),
);

const REQUIRED_DOCS = Object.freeze([
  "docs/checks.md",
  "docs/cli-reference.md",
  "docs/commercial-licensing.md",
  "docs/managed-fixes.md",
  "docs/privacy.md",
  "docs/reporting.md",
  "docs/support.md",
]);

const OTHER_PUBLIC_DOCS = Object.freeze([
  "docs/dependency-license-obligations.md",
  "docs/react-analysis.md",
  "docs/readability-complexity.md",
  "docs/structural-security-coverage.md",
]);

/** Shipped files that are neither compiled from src nor bundled packages. */
const REQUIRED_FIXED_FILES = Object.freeze([
  ...hookAssetFiles.map((file) => `${HOOKS_OUTPUT}/${file}`),
  ...VENDORED_FILES,
  ...COPIED_RUNTIME_FILES.map(({ output }) => output),
  "dist/features/python/data/pins.json",
  "SECURITY.md",
  "DISCLOSURE",
  "LICENSE",
  "README.md",
  "THIRD_PARTY_NOTICES.md",
  "schema/zedbee.schema.json",
  "plugins/swarm/references/scan.md",
  "plugins/swarm/README.md",
  "plugins/swarm/LICENSE",
  ...REQUIRED_DOCS,
  "licenses/reviewed-overrides.json",
  "licenses/reviewed-obligations.json",
]);

const REQUIRED_COMPILED_FILES = Object.freeze([
  "dist/cli.js",
  "dist/index.js",
  "dist/index.d.ts",
  "dist/eslint.js",
  "dist/eslint.d.ts",
  "dist/features/service/entry.js",
  "dist/features/service/data/identity-worker.js",
  "dist/features/service/data/file-hashes.js",
  "dist/features/service/data/identity-content.js",
  "dist/features/service/data/identity-parallel.js",
  "dist/features/service/data/installed-files.js",
  "dist/features/service/domain/client.js",
  "dist/features/service/cli/command.js",
  "dist/features/check-workers/data/executor.js",
  "dist/features/dead-code/data/knip-worker.js",
  "dist/features/dead-code/data/executor.js",
]);

const ALLOWED_FILES = Object.freeze([
  ...BUNDLED_FILES,
  ...REQUIRED_FIXED_FILES,
  ...OTHER_PUBLIC_DOCS,
  "package.json",
]);

export const REQUIRED_PACKAGE_FILES = Object.freeze([
  ...BUNDLED_FILES,
  ...REQUIRED_FIXED_FILES,
  ...REVIEWED_OVERRIDE_TEXTS,
  ...REQUIRED_COMPILED_FILES,
]);

function normalizedPackagePath(path) {
  return path.replaceAll("\\", "/").replace(/^package\//u, "");
}

export function isSourceModule(path) {
  return /\.(?:ts|tsx)$/u.test(path) && !path.endsWith(".d.ts");
}

function buildOutputPaths(sourcePaths) {
  return sourcePaths.flatMap((path) => {
    const normalized = normalizedPackagePath(path);
    if (!normalized.startsWith("src/") || !isSourceModule(normalized))
      throw new TypeError(`Invalid source module path: ${normalized}`);
    const stem = `dist/${normalized.slice("src/".length).replace(/\.(?:ts|tsx)$/u, "")}`;
    return [`${stem}.js`, `${stem}.js.map`, `${stem}.d.ts`, `${stem}.d.ts.map`];
  });
}

export function assertAllowedPackageFiles(paths, options) {
  const allowed = new Set([
    ...ALLOWED_FILES,
    ...options.reviewedOverridePaths.map(normalizedPackagePath),
    ...buildOutputPaths(options.sourcePaths),
  ]);
  const unexpected = paths
    .map(normalizedPackagePath)
    .filter((path) => !allowed.has(path));
  if (unexpected.length > 0) {
    throw new Error(
      `Package contains unapproved files: ${unexpected.join(", ")}`,
    );
  }
}

export function assertRequiredPackageFiles(paths) {
  const normalizedPaths = paths.map(normalizedPackagePath);
  const normalized = new Set(normalizedPaths);
  const missing = REQUIRED_PACKAGE_FILES.filter(
    (path) => !normalized.has(path),
  );
  if (missing.length > 0) {
    throw new Error(`Package is missing required files: ${missing.join(", ")}`);
  }
  const forbidden = normalizedPaths.filter(
    (path) =>
      /^(?:src|test|scripts|packages)\//u.test(path) ||
      /(?:^|\/)(?:raw-report|jscpd-report|gitleaks-report|osv-report)\b/iu.test(
        path,
      ),
  );
  if (forbidden.length > 0) {
    throw new Error(
      `Package contains forbidden files: ${forbidden.join(", ")}`,
    );
  }
}
