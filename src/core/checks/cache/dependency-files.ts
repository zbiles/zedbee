import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  type Stats,
} from "node:fs";
import { LIMITS } from "../../../shared/settings/limits.js";
import type { CaptureFailures } from "./capture-failure.js";
import { canonical } from "./path-presence.js";

/** Decodes bytes as TypeScript would. UTF-16BE input is swapped in place. */
export function decodeSource(buffer: Buffer): string {
  if (buffer[0] === 254 && buffer[1] === 255) {
    const even = buffer.subarray(0, buffer.length & ~1);
    even.swap16();
    return buffer.toString("utf16le", 2);
  }
  if (buffer[0] === 255 && buffer[1] === 254)
    return buffer.toString("utf16le", 2);
  return buffer.toString(
    "utf8",
    buffer[0] === 239 && buffer[1] === 187 && buffer[2] === 191 ? 3 : 0,
  );
}

function openWithoutFollowing(real: string): number {
  return openSync(
    real,
    constants.O_RDONLY |
      (constants.O_NONBLOCK ?? 0) |
      (constants.O_NOFOLLOW ?? 0),
  );
}

/** Reads an input that is too large, or too unstable, to be captured. */
export function readUncaptured(
  path: string,
  isAllowed: (real: string) => boolean,
): string | undefined {
  let fd: number | undefined;
  try {
    const real = canonical(path);
    if (real === undefined || !isAllowed(real)) return undefined;
    const metadata = statSync(real);
    fd = openWithoutFollowing(real);
    const opened = fstatSync(fd);
    if (
      !opened.isFile() ||
      opened.dev !== metadata.dev ||
      opened.ino !== metadata.ino ||
      canonical(path) !== real
    )
      return undefined;
    const bytes = readFileSync(fd);
    if (canonical(path) !== real) return undefined;
    return decodeSource(bytes);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Reads whole files within the per-file and total byte limits. */
export class BoundedFileReader {
  private bytes = 0;

  constructor(private readonly failures: CaptureFailures) {}

  /** Counts bytes that were captured without reading a file here. */
  count(bytes: number): void {
    this.bytes += bytes;
  }

  /** Records a capacity failure when one more file of `size` bytes does not fit. */
  exceedsByteBudget(size: number): boolean {
    if (size > LIMITS.dependencyInputs.fileBytes) {
      this.failures.capacity("fileBytes", size);
      return true;
    }
    if (this.bytes + size > LIMITS.dependencyInputs.bytes) {
      this.failures.capacity("bytes", this.bytes + size);
      return true;
    }
    return false;
  }

  /** Reads `real` through a no-follow descriptor that must still be `metadata`. */
  read(absolute: string, real: string, metadata: Stats): Buffer {
    const fd = openWithoutFollowing(real);
    try {
      const before = fstatSync(fd);
      if (
        before.dev !== metadata.dev ||
        before.ino !== metadata.ino ||
        canonical(absolute) !== real
      ) {
        this.failures.fail({ reason: "inputs-changed" });
        throw new Error("Changed dependency path");
      }
      if (
        !before.isFile() ||
        before.size > LIMITS.dependencyInputs.fileBytes ||
        this.bytes + before.size > LIMITS.dependencyInputs.bytes
      )
        throw new RangeError("Dependency capture bound");
      const buffer = this.readExactly(fd, before.size);
      const after = fstatSync(fd);
      if (
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        before.ctimeMs !== after.ctimeMs ||
        canonical(absolute) !== real
      )
        this.failures.fail({ reason: "inputs-changed" });
      this.bytes += buffer.length;
      return buffer;
    } finally {
      closeSync(fd);
    }
  }

  private readExactly(fd: number, size: number): Buffer {
    const buffer = Buffer.alloc(size);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(
        fd,
        buffer,
        offset,
        buffer.length - offset,
        offset,
      );
      if (count === 0) {
        this.failures.fail({ reason: "inputs-changed" });
        throw new Error("Changed dependency input");
      }
      offset += count;
    }
    return buffer;
  }
}
