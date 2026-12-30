import { constants } from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { LIMITS } from "../../../shared/settings/limits.js";
import { assertNotAborted } from "../errors.js";
import {
  containedPath,
  invalidSelectedPath,
  verifyDirectory,
} from "./contained-path.js";

/** Counts lines across chunks; a CRLF may be split between two of them. */
class LineCounter {
  private lines = 0;
  private hasTrailingText = false;
  private previousCR = false;

  get total(): number {
    return this.lines + Number(this.hasTrailingText);
  }

  add(text: string): void {
    if (!text.length) return;
    if (this.previousCR && text.startsWith("\n")) text = text.slice(1);
    if (!text.length) {
      this.previousCR = false;
      return;
    }
    this.previousCR = text.endsWith("\r");
    let lineEnd = 0;
    for (const match of text.matchAll(/\r\n|[\r\n\u2028\u2029]/gu)) {
      this.lines++;
      lineEnd = match.index + match[0].length;
    }
    this.hasTrailingText = lineEnd < text.length;
  }
}

export async function countSnapshotFileLines(
  snapshotRoot: string,
  repositoryPath: string,
  signal?: AbortSignal,
): Promise<number | undefined> {
  await verifyDirectory(snapshotRoot);
  const source = containedPath(snapshotRoot, repositoryPath);
  if (source === undefined) return invalidSelectedPath();
  const pathMetadata = await lstat(source);
  if (!pathMetadata.isFile() || pathMetadata.isSymbolicLink()) return undefined;
  let handle: FileHandle;
  try {
    handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") return undefined;
    throw error;
  }
  const buffer = Buffer.allocUnsafe(LIMITS.files.readChunkBytes);
  const decoder = new StringDecoder("utf8");
  const counter = new LineCounter();
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile()) return undefined;
    while (true) {
      assertNotAborted(signal);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      counter.add(decoder.write(buffer.subarray(0, bytesRead)));
    }
  } finally {
    await handle.close();
  }
  counter.add(decoder.end());
  return counter.total;
}
