import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { LIMITS } from "../../shared/settings/limits.js";
import {
  type ContainedFileReadHooks,
  withValidatedContainedFile,
} from "./open-contained-file.js";
import type { SnapshotRegistry } from "./snapshot-registry.js";

interface ContainedLineReadOptions extends ContainedFileReadHooks {
  readonly maxCodePoints: number;
}

/** Takes decoded text until it has seen every line it needs. */
interface TextSink {
  readonly finished: boolean;
  consume(text: string): void;
}

async function decodeInto(handle: FileHandle, sink: TextSink): Promise<void> {
  const decoder = new StringDecoder("utf8");
  const buffer = Buffer.allocUnsafe(LIMITS.files.readChunkBytes);
  while (!sink.finished) {
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
    if (bytesRead === 0) break;
    sink.consume(decoder.write(buffer.subarray(0, bytesRead)));
  }
  if (!sink.finished) sink.consume(decoder.end());
}

/** Keeps the start of each requested line, up to a code-point limit. */
class LineCollector implements TextSink {
  finished = false;
  private readonly lines = new Map<number, string>();
  private readonly requested: ReadonlySet<number>;
  private line = 1;
  private retained: string[] = [];
  private retainedCodePoints = 0;
  private skipLineFeed = false;

  constructor(
    lineNumbers: readonly number[],
    private readonly lastRequested: number,
    private readonly maxCodePoints: number,
  ) {
    this.requested = new Set(lineNumbers);
  }

  consume(text: string): void {
    for (const codePoint of text) {
      if (this.skipLineFeed) {
        this.skipLineFeed = false;
        if (codePoint === "\n") continue;
      }
      if (codePoint === "\r") {
        this.finishLine();
        this.skipLineFeed = true;
      } else if (
        codePoint === "\n" ||
        codePoint === "\u2028" ||
        codePoint === "\u2029"
      ) {
        this.finishLine();
      } else if (
        this.requested.has(this.line) &&
        this.retainedCodePoints < this.maxCodePoints
      ) {
        this.retained.push(codePoint);
        this.retainedCodePoints += 1;
      }
      if (this.finished) return;
    }
  }

  /** Call once at the end of the file, whose last line may be unterminated. */
  result(): ReadonlyMap<number, string> {
    if (!this.finished) this.keepLine();
    return this.lines;
  }

  private keepLine(): void {
    if (this.requested.has(this.line))
      this.lines.set(this.line, this.retained.join(""));
  }

  private finishLine(): void {
    this.keepLine();
    if (this.line >= this.lastRequested) {
      this.finished = true;
      return;
    }
    this.line += 1;
    this.retained = [];
    this.retainedCodePoints = 0;
  }
}

/** Hashes an inclusive line range, with every line ending counted as LF. */
class LineRangeDigest implements TextSink {
  finished = false;
  private readonly hash = createHash("sha256");
  private line = 1;
  private skipLineFeed = false;

  constructor(
    private readonly startLine: number,
    private readonly endLine: number,
  ) {}

  consume(text: string): void {
    for (const codePoint of text) {
      if (this.skipLineFeed) {
        this.skipLineFeed = false;
        if (codePoint === "\n") continue;
      }
      const inRange = this.line >= this.startLine && this.line <= this.endLine;
      if (
        codePoint === "\r" ||
        codePoint === "\n" ||
        codePoint === "\u2028" ||
        codePoint === "\u2029"
      ) {
        if (inRange) this.hash.update("\n", "utf8");
        if (codePoint === "\r") this.skipLineFeed = true;
        if (this.line >= this.endLine) {
          this.finished = true;
          return;
        }
        this.line += 1;
      } else if (inRange) {
        this.hash.update(codePoint, "utf8");
      }
    }
  }

  digest(): string {
    return this.hash.digest("hex");
  }
}

export async function readContainedLines(
  registry: SnapshotRegistry,
  repositoryPath: string,
  lineNumbers: readonly number[],
  options: ContainedLineReadOptions,
): Promise<ReadonlyMap<number, string>> {
  const { maxCodePoints } = options;
  if (!Number.isSafeInteger(maxCodePoints) || maxCodePoints < 0) {
    throw new TypeError("Expected a non-negative safe code-point limit");
  }
  if (lineNumbers.some((line) => !Number.isSafeInteger(line) || line < 1)) {
    throw new TypeError("Expected positive safe line numbers");
  }
  if (lineNumbers.length === 0) return new Map();
  const lastRequested = lineNumbers.reduce((last, line) =>
    Math.max(last, line),
  );
  return withValidatedContainedFile(
    registry,
    repositoryPath,
    options,
    async (handle) => {
      const collector = new LineCollector(
        lineNumbers,
        lastRequested,
        maxCodePoints,
      );
      await decodeInto(handle, collector);
      return collector.result();
    },
  );
}

export async function digestContainedLineRange(
  registry: SnapshotRegistry,
  repositoryPath: string,
  startLine: number,
  endLine: number,
): Promise<string> {
  if (
    !Number.isSafeInteger(startLine) ||
    !Number.isSafeInteger(endLine) ||
    startLine < 1 ||
    endLine < startLine
  ) {
    throw new TypeError("Expected a valid positive line range");
  }
  return withValidatedContainedFile(
    registry,
    repositoryPath,
    {},
    async (handle) => {
      const range = new LineRangeDigest(startLine, endLine);
      await decodeInto(handle, range);
      return range.digest();
    },
  );
}
