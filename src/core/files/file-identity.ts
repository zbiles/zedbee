/** Which file or folder a path pointed to, so a later swap can be noticed. */
export interface FileIdentity {
  readonly device: bigint;
  readonly inode: bigint;
}

interface FileNumbers {
  readonly dev: bigint;
  readonly ino: bigint;
}

export function fileIdentity(metadata: FileNumbers): FileIdentity {
  return { device: metadata.dev, inode: metadata.ino };
}

export function hasIdentity(
  metadata: FileNumbers,
  expected: FileIdentity,
): boolean {
  return metadata.dev === expected.device && metadata.ino === expected.inode;
}
