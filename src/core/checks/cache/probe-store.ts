import { LIMITS } from "../../../shared/settings/limits.js";
import type { CaptureFailures } from "./capture-failure.js";
import { dependencyTextBytes } from "./dependency-inputs.js";
import type { DependencyProbe } from "../contract/dependency-manifest.js";

export type CapturedEntry = {
  readonly probe: Exclude<DependencyProbe, { kind: "directory" }>;
  readonly text?: string;
  readonly bytes?: Buffer;
  readonly passthrough?: string;
  readonly unavailable?: boolean;
};

export type DirectoryListing = Extract<DependencyProbe, { kind: "directory" }>;

/** Retains probes within the metadata, name and probe-count limits. */
export class ProbeStore {
  private readonly entries = new Map<string, CapturedEntry>();
  private readonly listings = new Map<string, DirectoryListing>();
  private names = 0;
  private metadataBytes = 128;
  /** Optional acceleration consumes spare metadata capacity, never probe budget. */
  private readonly lexicalLookups = new Map<string, CapturedEntry>();
  private lookupBytes = 0;

  constructor(private readonly failures: CaptureFailures) {}

  entry(identifier: string): CapturedEntry | undefined {
    return this.entries.get(identifier);
  }

  listing(identifier: string): DirectoryListing | undefined {
    return this.listings.get(identifier);
  }

  lookup(absolute: string): CapturedEntry | undefined {
    return this.lexicalLookups.get(absolute);
  }

  probes(): DependencyProbe[] {
    return [
      ...[...this.entries.values()].map((entry) => entry.probe),
      ...this.listings.values(),
    ];
  }

  /** False, with the entry not retained, once a limit is reached. */
  addEntry(identifier: string, entry: CapturedEntry): boolean {
    const bytes =
      dependencyTextBytes(identifier) +
      512 +
      (entry.probe.kind === "file"
        ? dependencyTextBytes(entry.probe.realPath)
        : 0);
    if (!this.retain(bytes)) return false;
    this.entries.set(identifier, entry);
    return true;
  }

  /** The retained listing, or undefined once a limit is reached. */
  addListing(
    identifier: string,
    entry: Extract<DependencyProbe, { kind: "entry" }>,
    names: DirectoryListing["names"],
  ): DirectoryListing | undefined {
    this.names += names.length;
    if (this.names > LIMITS.dependencyInputs.names) {
      this.failures.capacity("names", this.names);
      return undefined;
    }
    const bytes = names.reduce(
      (total, item) => total + dependencyTextBytes(item.name) + 256,
      dependencyTextBytes(identifier) + 256,
    );
    if (!this.retain(bytes)) return undefined;
    const listing = {
      kind: "directory" as const,
      path: entry.path,
      identity: entry.identity,
      names: Object.freeze(names.map((name) => Object.freeze(name))),
    };
    this.listings.set(identifier, listing);
    return listing;
  }

  /** Lets a retained entry be found again without identifying its path. */
  rememberLookup(absolute: string, entry: CapturedEntry): void {
    const bytes = dependencyTextBytes(absolute) + 128;
    if (
      this.failures.first === undefined &&
      this.entries.get(entry.probe.path) === entry &&
      this.lookupBytes + bytes <= LIMITS.observationCache.lookupBytes &&
      this.metadataBytes + this.lookupBytes + bytes <=
        LIMITS.dependencyInputs.metadataBytes
    ) {
      this.lexicalLookups.set(absolute, entry);
      this.lookupBytes += bytes;
    }
  }

  private retain(bytes: number): boolean {
    if (this.failures.first !== undefined) return false;
    this.metadataBytes += bytes;
    if (
      this.metadataBytes + this.lookupBytes >
      LIMITS.dependencyInputs.metadataBytes
    ) {
      this.lexicalLookups.clear();
      this.lookupBytes = 0;
    }
    if (this.metadataBytes > LIMITS.dependencyInputs.metadataBytes) {
      this.failures.capacity("metadataBytes", this.metadataBytes);
      return false;
    }
    if (
      this.entries.size + this.listings.size >=
      LIMITS.dependencyInputs.probes
    ) {
      this.failures.capacity(
        "probes",
        this.entries.size + this.listings.size + 1,
      );
      return false;
    }
    return true;
  }
}
