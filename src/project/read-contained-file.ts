import { InvalidUtf8Error, decodeLosslessUtf8 } from "../shared/utf8.js";
import {
  type ContainedFileReadHooks,
  ContainedFileSizeError,
  unreadablePath,
  withValidatedContainedFile,
} from "./open-contained-file.js";
import {
  assertFileSizeLimit,
  readBoundedBytes,
} from "./read-contained-bytes.js";
import type { SnapshotRegistry } from "./snapshot-registry.js";
import { capturedSourceInput } from "./source-capture.js";

export interface ContainedFileReadOptions extends ContainedFileReadHooks {
  readonly maxBytes?: number;
  readonly requireValidUtf8?: boolean;
}

export async function readContainedFile(
  registry: SnapshotRegistry,
  repositoryPath: string,
  options: ContainedFileReadOptions = {},
): Promise<string> {
  const maxBytes = options.maxBytes;
  if (maxBytes !== undefined) assertFileSizeLimit(maxBytes);
  const captured = capturedSourceInput(registry.snapshotRoot, repositoryPath);
  if (captured !== undefined) {
    if (captured.text === undefined) throw unreadablePath(repositoryPath);
    if (maxBytes !== undefined && captured.byteLength > maxBytes)
      throw new ContainedFileSizeError(repositoryPath, maxBytes);
    if (options.requireValidUtf8 === true && captured.validUtf8 !== true)
      throw new InvalidUtf8Error();
    return captured.text;
  }
  return withValidatedContainedFile(
    registry,
    repositoryPath,
    options,
    async (handle, size) => {
      if (maxBytes === undefined) {
        return options.requireValidUtf8 === true
          ? decodeLosslessUtf8(await handle.readFile())
          : handle.readFile({ encoding: "utf8" });
      }
      if (size > BigInt(maxBytes))
        throw new ContainedFileSizeError(repositoryPath, maxBytes);
      const bytes = await readBoundedBytes(handle, repositoryPath, maxBytes);
      return options.requireValidUtf8 === true
        ? decodeLosslessUtf8(bytes)
        : bytes.toString("utf8");
    },
  );
}
