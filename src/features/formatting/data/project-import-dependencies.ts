import { LIMITS } from "../../../shared/settings/limits.js";
import { lstat, mkdir, realpath, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type ImportSourceCapture,
  ImportCaptureError,
  readBoundedImportFile,
} from "./project-import-capture.js";

const PACKAGE_NAME = /^(?:@[a-z0-9_~.-]+\/)?[a-z0-9_~.-]+$/iu;

export function isImportPackageName(name: string): boolean {
  return (
    PACKAGE_NAME.test(name) &&
    !name.split("/").some((part) => part === "." || part === "..")
  );
}

const DEPENDENCY_SECTIONS = [
  "dependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

async function readManifest(
  packageRoot: string,
): Promise<Record<string, unknown>> {
  try {
    const bytes = await readBoundedImportFile(
      join(packageRoot, "package.json"),
      packageRoot,
    );
    return JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new ImportCaptureError();
  }
}

function declaredPackages(
  manifest: Readonly<Record<string, unknown>>,
): readonly string[] {
  const names = new Set<string>();
  for (const section of DEPENDENCY_SECTIONS) {
    const declarations = manifest[section];
    if (
      typeof declarations !== "object" ||
      declarations === null ||
      Array.isArray(declarations)
    )
      continue;
    for (const name of Object.keys(declarations)) {
      if (!isImportPackageName(name)) throw new ImportCaptureError();
      names.add(name);
      if (names.size > LIMITS.projectPrettier.importPackages)
        throw new ImportCaptureError();
    }
  }
  return [...names].sort();
}

/** Follow only manifest-declared installed package edges, within shared budgets. */
export class ImportDependencyCapture {
  /** Where each installed package was first copied. */
  private readonly packages = new Map<string, string>();
  private edges = 0;

  constructor(
    private readonly capture: ImportSourceCapture,
    private readonly signal: AbortSignal,
  ) {}

  async copy(source: string, destination: string, key: string): Promise<void> {
    this.signal.throwIfAborted();
    const canonical = await realpath(source);
    const existing = this.packages.get(canonical);
    if (existing !== undefined) {
      if (existing !== destination) await linkPackage(existing, destination);
      return;
    }
    if (this.packages.size >= LIMITS.projectPrettier.importPackages)
      throw new ImportCaptureError();
    this.packages.set(canonical, destination);
    await this.capture.copy(canonical, destination, key);
    for (const name of declaredPackages(await readManifest(canonical))) {
      if (++this.edges > LIMITS.projectPrettier.importEdges)
        throw new ImportCaptureError();
      const installed = await this.find(canonical, name);
      if (installed === undefined) continue; // Missing optional/peer packages stay unavailable.
      const dependencyKey = `${key}/node_modules/${name}`;
      await this.capture.recordLink(
        dependencyKey,
        installed,
        await realpath(installed),
      );
      await this.copy(
        installed,
        join(destination, "node_modules", name),
        dependencyKey,
      );
    }
  }

  private async find(
    source: string,
    name: string,
  ): Promise<string | undefined> {
    let directory = source;
    for (
      let depth = 0;
      depth < LIMITS.projectPrettier.importLookupDepth;
      depth++
    ) {
      this.signal.throwIfAborted();
      const candidate = join(directory, "node_modules", name);
      const metadata = await lstat(candidate).catch(() => undefined);
      if (metadata?.isDirectory() || metadata?.isSymbolicLink())
        return candidate;
      const parent = dirname(directory);
      if (parent === directory) return undefined;
      directory = parent;
    }
    throw new ImportCaptureError();
  }
}

async function linkPackage(
  existing: string,
  destination: string,
): Promise<void> {
  await mkdir(dirname(destination), { recursive: true });
  await symlink(
    existing,
    destination,
    process.platform === "win32" ? "junction" : "dir",
  );
}
