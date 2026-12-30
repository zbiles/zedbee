import { lstat, realpath } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { isContainedPath } from "../shared/repository-path.js";
import { LIMITS } from "../settings/limits.js";

export type ProbeResult = "present" | "missing" | "unverified";

function supportedInstalledPath(
  checkout: string,
  rootPackages: string | undefined,
  path: string,
): boolean {
  if (rootPackages !== undefined && isContainedPath(rootPackages, path))
    return true;
  return (
    isContainedPath(checkout, path) &&
    relative(checkout, path).split(sep).includes("node_modules")
  );
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/**
 * Looks for installed package manifests by metadata only, within one budget
 * shared by every lookup.
 */
export class InstallationProbe {
  readonly #observed = new Map<string, ProbeResult>();
  #limited = false;

  private constructor(
    readonly checkout: string,
    private readonly rootPackages: string | undefined,
  ) {}

  static async open(repositoryRoot: string): Promise<InstallationProbe> {
    const checkout = await realpath(repositoryRoot);
    const rootPackages = await realpath(join(checkout, "node_modules")).catch(
      () => undefined,
    );
    return new InstallationProbe(checkout, rootPackages);
  }

  /** Whether a bound left some lookup incomplete. */
  get limited(): boolean {
    return this.#limited;
  }

  /** Whether the lookup budget is used up. */
  get spent(): boolean {
    return this.#observed.size >= LIMITS.doctor.probes;
  }

  /** Finds a package the way Node would, from the project folder upward. */
  async findPackage(project: string, name: string): Promise<ProbeResult> {
    let directory = project;
    for (let depth = 0; depth < LIMITS.doctor.ancestors; depth++) {
      const outcome = await this.#manifest(
        join(directory, "node_modules", name, "package.json"),
      );
      if (outcome !== "missing" || directory === this.checkout) return outcome;
      directory = dirname(directory);
    }
    this.#limited = true;
    return "unverified";
  }

  async #manifest(path: string): Promise<ProbeResult> {
    const cached = this.#observed.get(path);
    if (cached !== undefined) return cached;
    if (this.#observed.size >= LIMITS.doctor.probes) {
      this.#limited = true;
      return "unverified";
    }
    const result = await this.#inspect(path);
    this.#observed.set(path, result);
    return result;
  }

  async #inspect(path: string): Promise<ProbeResult> {
    try {
      const canonical = await realpath(path);
      // Do not inspect metadata beyond the same installed-package containment
      // accepted by scans (including a canonical root node_modules link).
      if (!this.#supported(canonical)) return "unverified";
      const metadata = await lstat(canonical);
      return metadata.isFile() && metadata.size <= LIMITS.files.manifestBytes
        ? "present"
        : "unverified";
    } catch (error) {
      return isMissing(error) ? this.#explainAbsence(path) : "unverified";
    }
  }

  /**
   * Checks from the checkout downward so an absent leaf behind an unsupported
   * link is never mistaken for an absent installation.
   */
  async #explainAbsence(path: string): Promise<ProbeResult> {
    const components = relative(this.checkout, path).split(sep);
    if (components.length > LIMITS.doctor.ancestors) {
      this.#limited = true;
      return "unverified";
    }
    let ancestor = this.checkout;
    for (const component of components) {
      ancestor = join(ancestor, component);
      try {
        const canonical = await realpath(ancestor);
        const metadata = await lstat(ancestor);
        if (
          !this.#supported(canonical) &&
          (metadata.isSymbolicLink() ||
            !isContainedPath(this.checkout, canonical))
        )
          return "unverified";
      } catch (error) {
        return isMissing(error) ? lexicalResult(ancestor) : "unverified";
      }
    }
    return "unverified";
  }

  #supported(path: string): boolean {
    return supportedInstalledPath(this.checkout, this.rootPackages, path);
  }
}

/**
 * A dangling link exists lexically, but its target is not a supported
 * installation. Only genuine absence is missing.
 */
async function lexicalResult(path: string): Promise<ProbeResult> {
  try {
    await lstat(path);
    return "unverified";
  } catch (error) {
    return isMissing(error) ? "missing" : "unverified";
  }
}
