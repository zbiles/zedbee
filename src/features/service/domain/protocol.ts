import { createHmac, timingSafeEqual } from "node:crypto";
import { AnalyzerCapacityError } from "../../check-workers/index.js";
import { ServiceUnavailableError } from "../../../core/platform/service-unavailable.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { SHA256_HEX } from "../../../shared/sha256.js";

const UTF8 = new TextDecoder("utf-8", { fatal: true });
type ServiceConcurrency = 1 | 2 | 4;

export function isServiceConcurrency(
  value: unknown,
): value is ServiceConcurrency {
  return value === 1 || value === 2 || value === 4;
}

export class ByteBudget {
  used = 0;
  private readonly waiters = new Set<() => void>();
  constructor(readonly limit: number) {}
  reserve(bytes: number): () => void {
    if (
      !Number.isSafeInteger(bytes) ||
      bytes < 0 ||
      this.used + bytes > this.limit
    )
      throw new AnalyzerCapacityError("request");
    this.used += bytes;
    let held = true;
    return () => {
      if (held) {
        held = false;
        this.used -= bytes;
        for (const waiter of [...this.waiters]) waiter();
      }
    };
  }
  acquire(
    bytes: number,
    signal: AbortSignal,
    headroom = 0,
  ): Promise<() => void> {
    if (
      !Number.isSafeInteger(bytes) ||
      bytes < 0 ||
      bytes > this.limit - headroom
    )
      return Promise.reject(new AnalyzerCapacityError("request"));
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        this.waiters.delete(attempt);
        signal.removeEventListener("abort", abort);
      };
      const abort = () => {
        cleanup();
        reject(new ServiceUnavailableError());
      };
      const attempt = () => {
        if (signal.aborted) {
          abort();
          return;
        }
        if (this.used + bytes > this.limit - headroom) return;
        cleanup();
        resolve(this.reserve(bytes));
      };
      this.waiters.add(attempt);
      signal.addEventListener("abort", abort, { once: true });
      attempt();
    });
  }
}

export class FrameDecoder {
  private header = Buffer.alloc(4);
  private headerBytes = 0;
  private body: Buffer | undefined;
  private bodyBytes = 0;
  private release: (() => void) | undefined;
  private closed = false;
  constructor(
    private readonly budget: ByteBudget,
    public limit: number,
    private readonly receive: (value: unknown, release: () => void) => void,
  ) {}
  push(chunk: Buffer): void {
    if (this.closed) throw new ServiceUnavailableError();
    let offset = 0;
    try {
      while (offset < chunk.length) {
        if (!this.body) {
          const count = Math.min(4 - this.headerBytes, chunk.length - offset);
          chunk.copy(this.header, this.headerBytes, offset, offset + count);
          this.headerBytes += count;
          offset += count;
          if (this.headerBytes !== 4) continue;
          const length = this.header.readUInt32BE();
          if (!length || length > this.limit)
            throw new AnalyzerCapacityError("request");
          this.release = this.budget.reserve(length);
          this.body = Buffer.allocUnsafe(length);
        }
        const count = Math.min(
          this.body.length - this.bodyBytes,
          chunk.length - offset,
        );
        chunk.copy(this.body, this.bodyBytes, offset, offset + count);
        this.bodyBytes += count;
        offset += count;
        if (this.bodyBytes !== this.body.length) continue;
        const body = this.body,
          release = this.release!;
        this.body = undefined;
        this.release = undefined;
        this.bodyBytes = 0;
        this.headerBytes = 0;
        try {
          this.receive(decodeJson(body), release);
        } catch (error) {
          release();
          throw error;
        }
      }
    } catch (error) {
      this.close();
      throw error;
    }
  }
  close(): void {
    this.closed = true;
    this.release?.();
    this.release = undefined;
    this.body = undefined;
    this.bodyBytes = 0;
    this.headerBytes = 0;
  }
}

export function decodeJson(bytes: Buffer): unknown {
  // Bound parser nesting before JSON allocation; strings and escapes are lexical.
  let depth = 0,
    quoted = false,
    escaped = false;
  for (const byte of bytes) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (byte === 92) escaped = true;
      else if (byte === 34) quoted = false;
    } else if (byte === 34) quoted = true;
    else if (byte === 123 || byte === 91) {
      if (++depth > 128) throw new ServiceUnavailableError();
    } else if (byte === 125 || byte === 93) depth--;
  }
  return JSON.parse(UTF8.decode(bytes));
}

export function encodeJsonFrame(
  json: string,
  limit = LIMITS.service.frameBytes,
): Buffer {
  const length = Buffer.byteLength(json);
  if (!length || length > limit) throw new AnalyzerCapacityError("request");
  const frame = Buffer.allocUnsafe(length + 4);
  frame.writeUInt32BE(length);
  frame.write(json, 4);
  return frame;
}

export function encodeFrame(
  value: unknown,
  limit = LIMITS.service.frameBytes,
): Buffer {
  const json = JSON.stringify(value);
  if (json === undefined) throw new ServiceUnavailableError();
  return encodeJsonFrame(json, limit);
}

/** What one side proves: its role, for this service and both fresh nonces. */
interface ServiceChallenge {
  readonly role: "client" | "server";
  readonly identity: string;
  readonly clientNonce: string;
  readonly serverNonce: string;
}

export function proof(secret: string, challenge: ServiceChallenge): string {
  return createHmac("sha256", Buffer.from(secret, "hex"))
    .update(
      JSON.stringify([
        "zedbee-service-v1",
        challenge.role,
        challenge.identity,
        challenge.clientNonce,
        challenge.serverNonce,
      ]),
    )
    .digest("hex");
}

export function verifyProof(
  value: unknown,
  secret: string,
  challenge: ServiceChallenge,
): boolean {
  return (
    typeof value === "string" &&
    SHA256_HEX.test(value) &&
    timingSafeEqual(
      Buffer.from(value, "hex"),
      Buffer.from(proof(secret, challenge), "hex"),
    )
  );
}

export function throwFirstRejection(
  results: readonly PromiseSettledResult<unknown>[],
): void {
  const failure = results.find((result) => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
}
