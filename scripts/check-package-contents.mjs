import {
  hookAssetFiles,
  generateManagedHooks,
} from "./generate-managed-react-hooks.mjs";
import { spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { commandInvocation } from "./command-invocation.mjs";
import { refreshPackManifests } from "./release-pack-manifests.mjs";
import { pathToFileURL } from "node:url";
import {
  assertVendoredDependencyLock,
  VENDORED_FILES,
} from "./vendored-dependencies.mjs";

const reviewedOverrides = JSON.parse(
  readFileSync(
    new URL("../licenses/reviewed-overrides.json", import.meta.url),
    "utf8",
  ),
);
const reviewedOverrideTexts = [
  ...new Set(reviewedOverrides.overrides.map((override) => override.textFile)),
].sort();

const PUBLIC_DOCS = Object.freeze([
  "docs/checks.md",
  "docs/cli-reference.md",
  "docs/commercial-licensing.md",
  "docs/dependency-license-obligations.md",
  "docs/managed-fixes.md",
  "docs/privacy.md",
  "docs/react-analysis.md",
  "docs/readability-complexity.md",
  "docs/reporting.md",
  "docs/structural-security-coverage.md",
  "docs/support.md",
]);

// Keep an exact, reviewed inventory: managed runtimes and their transitive
// dependencies must be isolated without admitting arbitrary node_modules files.
// Regenerate explicitly with npm run bundles:generate after dependency updates.
const bundledInventory = JSON.parse(
  readFileSync(new URL("./bundled-dependencies.json", import.meta.url), "utf8"),
);
const MANAGED_BUNDLED_DEPENDENCIES = Object.freeze([
  // Dependency Cruiser resolves its optional TypeScript engine from its own
  // location, so it must live alongside the managed compiler too.
  "dependency-cruiser",
  "fdir",
  "formatly",
  "get-tsconfig",
  // Keep Ink and its reconciler beside the private React runtime so their
  // imports never resolve an app installation.
  "ink",
  "jiti",
  "prettier",
  "react",
  "strip-json-comments",
  "typescript",
  "typescript-eslint",
  "unbash",
  "zod",
]);
export const BUNDLED_PACKAGE_NAMES = Object.freeze(
  // npm reports only packages at the top of the bundled node_modules tree.
  bundledInventory.packages
    .filter((entry) => entry.path === `node_modules/${entry.name}`)
    .map((entry) => entry.name)
    .sort(),
);
const BUNDLED_FILES = Object.freeze(
  bundledInventory.packages.flatMap((entry) =>
    entry.files.map((file) => `${entry.path}/${file}`),
  ),
);

export function assertBundledDependencyLock(manifest, lockfile) {
  if (
    !Array.isArray(manifest.bundleDependencies) ||
    JSON.stringify([...manifest.bundleDependencies].sort()) !==
      JSON.stringify([...MANAGED_BUNDLED_DEPENDENCIES].sort())
  ) {
    throw new Error(
      "Package must bundle the managed engines and private application runtimes.",
    );
  }
  for (const entry of bundledInventory.packages) {
    const locked = lockfile.packages?.[entry.path];
    if (
      locked?.version !== entry.version ||
      locked?.integrity !== entry.integrity
    ) {
      throw new Error(
        `Bundled dependency inventory does not match the lockfile: ${entry.path}`,
      );
    }
  }
  for (const name of MANAGED_BUNDLED_DEPENDENCIES) {
    const entry = bundledInventory.packages.find(
      (entry) => entry.path === `node_modules/${name}`,
    );
    if (
      entry === undefined ||
      manifest.dependencies?.[name] !== entry.version
    ) {
      throw new Error(
        `Bundled ${name} must match the pinned managed dependency.`,
      );
    }
  }
}

const MANAGED_HOOKS_FILES = hookAssetFiles.map(
  (file) => `dist/vendor/react-hooks/7.1.1/${file}`,
);

const FIXED_PACKAGE_FILES = Object.freeze([
  ...MANAGED_HOOKS_FILES,
  "dist/checkout/start.mjs",
  "dist/checkout/install-record.mjs",
  "dist/checkout/worktree-packages.mjs",
  "dist/checkout/worktree-packages.d.mts",
  "dist/setup/install-dependency.mjs",
  "dist/setup/install-dependency.d.mts",
  ...VENDORED_FILES,
  "SECURITY.md",
  "DISCLOSURE",
  "LICENSE",
  "README.md",
  "THIRD_PARTY_NOTICES.md",
  "package.json",
  "schema/zedbee.schema.json",
  "plugins/swarm/references/scan.md",
  "plugins/swarm/README.md",
  "plugins/swarm/LICENSE",
  ...PUBLIC_DOCS,
  "licenses/reviewed-overrides.json",
  "licenses/reviewed-obligations.json",
  "dist/checks/dead-code/resolver.wasm",
  "dist/checks/dead-code/resolver.LICENSE",
  "dist/checks/dead-code/resolver.provenance.json",
  "dist/checks/python/pins.json",
]);

export const REQUIRED_PACKAGE_FILES = Object.freeze([
  ...MANAGED_HOOKS_FILES,
  ...VENDORED_FILES,
  ...BUNDLED_FILES,
  "SECURITY.md",
  "DISCLOSURE",
  "LICENSE",
  "README.md",
  "THIRD_PARTY_NOTICES.md",
  "schema/zedbee.schema.json",
  "plugins/swarm/references/scan.md",
  "plugins/swarm/README.md",
  "plugins/swarm/LICENSE",
  "docs/checks.md",
  "docs/cli-reference.md",
  "docs/managed-fixes.md",
  "docs/privacy.md",
  "docs/reporting.md",
  "docs/support.md",
  "docs/commercial-licensing.md",
  "licenses/reviewed-overrides.json",
  "licenses/reviewed-obligations.json",
  ...reviewedOverrideTexts,
  "dist/checkout/start.mjs",
  "dist/checkout/install-record.mjs",
  "dist/checkout/worktree-packages.mjs",
  "dist/checkout/worktree-packages.d.mts",
  "dist/setup/install-dependency.mjs",
  "dist/setup/install-dependency.d.mts",
  "dist/cli.js",
  "dist/index.js",
  "dist/index.d.ts",
  "dist/eslint.js",
  "dist/eslint.d.ts",
  "dist/service/entry.js",
  "dist/service/identity-worker.js",
  "dist/service/identity-content.js",
  "dist/service/identity-parallel.js",
  "dist/service/client.js",
  "dist/commands/service/command.js",
  "dist/checks/runner/executor.js",
  "dist/checks/dead-code/knip-worker.js",
  "dist/checks/dead-code/executor.js",
  "dist/checks/dead-code/resolver.wasm",
  "dist/checks/dead-code/resolver.LICENSE",
  "dist/checks/dead-code/resolver.provenance.json",
  "dist/checks/python/pins.json",
]);

function normalizedPackagePath(path) {
  return path.replaceAll("\\", "/").replace(/^package\//u, "");
}

function buildOutputPaths(sourcePaths) {
  return sourcePaths.flatMap((path) => {
    const normalized = normalizedPackagePath(path);
    if (
      !normalized.startsWith("src/") ||
      !/\.(?:ts|tsx)$/u.test(normalized) ||
      normalized.endsWith(".d.ts")
    ) {
      throw new TypeError(`Invalid source module path: ${normalized}`);
    }
    const stem = `dist/${normalized.slice("src/".length).replace(/\.(?:ts|tsx)$/u, "")}`;
    return [`${stem}.js`, `${stem}.js.map`, `${stem}.d.ts`, `${stem}.d.ts.map`];
  });
}

export function assertAllowedPackageFiles(paths, options) {
  const allowed = new Set([
    ...BUNDLED_FILES,
    ...FIXED_PACKAGE_FILES,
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

export function assertPackMetadata(packOutput, expectedVersion) {
  const parsed = JSON.parse(packOutput);
  const record = parsed[0];
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 1 ||
    record?.name !== "zedbee" ||
    record?.version !== expectedVersion
  ) {
    throw new Error("Package identity does not match the release manifest.");
  }
  if (
    !Array.isArray(record.bundled) ||
    JSON.stringify([...record.bundled].sort()) !==
      JSON.stringify(BUNDLED_PACKAGE_NAMES)
  ) {
    throw new Error(
      "Package bundled dependencies must match the reviewed managed engine inventory.",
    );
  }
  const cli = Array.isArray(record.files)
    ? record.files.find((file) => file?.path === "dist/cli.js")
    : undefined;
  if (
    process.platform !== "win32" &&
    (typeof cli?.mode !== "number" ||
      !Number.isInteger(cli.mode) ||
      (cli.mode & 0o111) === 0)
  ) {
    throw new Error("Package CLI entrypoint must be executable.");
  }
}

function sourceModulePaths(root) {
  const sourceRoot = join(root, "src");
  const paths = [];
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(path);
      } else if (
        entry.isFile() &&
        /\.(?:ts|tsx)$/u.test(entry.name) &&
        !entry.name.endsWith(".d.ts")
      ) {
        paths.push(relative(root, path).replaceAll("\\", "/"));
      } else if (entry.isSymbolicLink()) {
        throw new Error("Source modules must not contain symbolic links.");
      }
    }
  };
  visit(sourceRoot);
  return paths.sort();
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

export function packageFilePaths(packOutput) {
  const parsed = JSON.parse(packOutput);
  if (!Array.isArray(parsed) || !Array.isArray(parsed[0]?.files)) {
    throw new Error("npm pack returned invalid JSON");
  }
  return parsed[0].files
    .map((file) => file?.path)
    .filter((path) => typeof path === "string");
}

/** Apply the same strict allowlist to the checked pack and the release archive. */
export function assertCanonicalPackedContents(root, packOutput) {
  const paths = packageFilePaths(packOutput);
  assertRequiredPackageFiles(paths);
  assertAllowedPackageFiles(paths, {
    sourcePaths: sourceModulePaths(root),
    reviewedOverridePaths: reviewedOverrideTexts,
  });
}

function main() {
  const temporaryRoot = mkdtempSync(join(tmpdir(), "zedbee-package-check-"));
  const temporaryCache = join(temporaryRoot, "npm-cache");
  const artifactDirectory = join(temporaryRoot, "artifacts");
  try {
    mkdirSync(artifactDirectory);
    const root = process.cwd();
    generateManagedHooks(root, false);
    const catalog = spawnSync(
      process.execPath,
      [resolve(root, "scripts/generate-telemetry-catalog.mjs"), "--check"],
      { cwd: root, stdio: "inherit" },
    );
    if (catalog.error || catalog.status !== 0)
      throw new Error(
        "Telemetry finding catalog must match the bundled analyzers before packaging.",
      );
    const pack = (directory) => {
      refreshPackManifests(directory);
      const invocation = commandInvocation("npm", [
        "pack",
        directory,
        "--json",
        "--ignore-scripts",
        "--pack-destination",
        artifactDirectory,
      ]);
      const packed = spawnSync(invocation.executable, invocation.args, {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, npm_config_cache: temporaryCache },
      });
      if (packed.error !== undefined) throw packed.error;
      if (packed.status !== 0) {
        throw new Error(packed.stderr || `npm pack failed for ${directory}`);
      }
      const metadata = JSON.parse(packed.stdout);
      const filename = metadata[0]?.filename;
      if (
        typeof filename !== "string" ||
        basename(filename) !== filename ||
        !statSync(resolve(artifactDirectory, filename)).isFile()
      ) {
        throw new Error(
          `npm pack did not create a safe artifact for ${directory}`,
        );
      }
      return packed.stdout;
    };
    const coreOutput = pack(root);
    assertCanonicalPackedContents(root, coreOutput);
    const corePackage = JSON.parse(
      readFileSync(resolve(root, "package.json"), "utf8"),
    );
    const lockfile = JSON.parse(
      readFileSync(resolve(root, "package-lock.json"), "utf8"),
    );
    assertBundledDependencyLock(corePackage, lockfile);
    assertVendoredDependencyLock(corePackage, lockfile);
    for (const entry of bundledInventory.packages) {
      const installed = JSON.parse(
        readFileSync(resolve(root, entry.path, "package.json"), "utf8"),
      );
      if (
        installed.name !== entry.name ||
        installed.version !== entry.version
      ) {
        throw new Error(
          `Bundled dependency does not match the reviewed inventory: ${entry.path}`,
        );
      }
    }
    assertPackMetadata(coreOutput, corePackage.version);
    if (corePackage.license !== "PolyForm-Small-Business-1.0.0") {
      throw new Error(
        "Core package must declare PolyForm-Small-Business-1.0.0.",
      );
    }
  } finally {
    const canonicalTemp = realpathSync(tmpdir());
    const canonicalRoot = realpathSync(temporaryRoot);
    if (
      dirname(canonicalRoot) !== canonicalTemp ||
      !basename(canonicalRoot).startsWith("zedbee-package-check-") ||
      !lstatSync(canonicalRoot).isDirectory()
    ) {
      throw new Error("Refused to clean an invalid package-check path.");
    }
    rmSync(canonicalRoot, { recursive: true, force: false });
  }
  process.stdout.write("Core package contents passed.\n");
}

const entryPoint = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href
  : undefined;
if (entryPoint === import.meta.url) {
  try {
    main();
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
