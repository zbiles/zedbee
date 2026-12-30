export interface ReleaseManifest {
  readonly name?: unknown;
  readonly version?: unknown;
}

export function assertPackMetadata(
  packOutput: string,
  expectedVersion: string,
): void;

export function releaseArtifactFilename(
  packOutput: string,
  manifest: ReleaseManifest,
): string;
