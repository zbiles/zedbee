import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execa } from "execa";
import { onTestFinished } from "vitest";

export const projectRoot = fileURLToPath(new URL("../..", import.meta.url));

export const checkScriptPath = join(
  projectRoot,
  "scripts",
  "check-production-licenses.mjs",
);

export const generateScriptPath = join(
  projectRoot,
  "scripts",
  "generate-production-licenses.mjs",
);

export const licensingModule = (name: string) =>
  pathToFileURL(join(projectRoot, "scripts", "licensing", name)).href;

export const fixtureRoot = join(projectRoot, "test", "fixtures", "licensing");

export type LicenseResult =
  { allowed: true; selected: string } | { allowed: false; reason: string };

export type Lockfile = {
  name: string;
  version: string;
  lockfileVersion: number;
  packages: Record<string, Record<string, unknown>>;
};

export const { evaluateLicense } = (await import(
  licensingModule("license-policy.mjs")
)) as { evaluateLicense(license: string | undefined): LicenseResult };

export const { generateThirdPartyNotices } = (await import(
  licensingModule("license-artifacts.mjs")
)) as {
  generateThirdPartyNotices(root: string): Promise<string>;
};

export const { buildProductionInventory } = (await import(
  licensingModule("production-inventory.mjs")
)) as {
  buildProductionInventory(root: string): Promise<{
    schemaVersion: number;
    packages: Array<{
      name: string;
      version: string;
      license: string | null;
      repository: unknown;
      licenseFile: string | null;
      legalFiles: string[];
      dependencyPath: string[];
    }>;
  }>;
};

export const { findProductionDependencies } = (await import(
  licensingModule("production-dependencies.mjs")
)) as {
  findProductionDependencies(
    lockfile: Lockfile,
    vendoredDependencies?: Record<string, string>,
  ): Array<{
    packagePath: string;
    dependencyPath: string[];
  }>;
};

export async function createFixtureRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "zedbee-license-test-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

export async function readLockfileFixture(filename: string): Promise<Lockfile> {
  return JSON.parse(
    await readFile(join(fixtureRoot, filename), "utf8"),
  ) as Lockfile;
}

export async function writeLockfile(
  root: string,
  contents: Lockfile | string,
): Promise<void> {
  await writeFile(
    join(root, "package-lock.json"),
    typeof contents === "string"
      ? contents
      : `${JSON.stringify(contents, null, 2)}\n`,
  );
}

export async function runLicenseCheck(root: string) {
  return execa(process.execPath, [checkScriptPath], {
    cwd: root,
    reject: false,
    stdin: "ignore",
  });
}

export async function runLicenseGenerate(root: string) {
  return execa(process.execPath, [generateScriptPath], {
    cwd: root,
    reject: false,
    stdin: "ignore",
  });
}

export async function writeAllowedFixture(root: string): Promise<void> {
  await writeLockfile(root, {
    name: "allowed-fixture",
    version: "1.0.0",
    lockfileVersion: 3,
    packages: {
      "": { dependencies: { alpha: "1.0.0" } },
      "node_modules/alpha": { version: "1.0.0", license: "MIT" },
    },
  });
  await writePackage(root, "node_modules/alpha", {
    name: "alpha",
    version: "1.0.0",
    license: "MIT",
  });
}

export async function writePackage(
  root: string,
  packagePath: string,
  metadata: Record<string, unknown>,
  licenseFile: string | null = "LICENSE",
): Promise<void> {
  const directory = join(root, packagePath);
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "package.json"),
    `${JSON.stringify(metadata, null, 2)}\n`,
  );
  if (licenseFile !== null) {
    await writeFile(join(directory, licenseFile), "fixture license\n");
  }
}
