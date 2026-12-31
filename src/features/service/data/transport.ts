import { isFileNotFound } from "../../../shared/path-errors.js";
import { chmod, lstat, unlink } from "node:fs/promises";
import { type Server, type Socket, createServer } from "node:net";
import { join } from "node:path";
import { AnalyzerCapacityError } from "../../check-workers/index.js";
import { ServiceUnavailableError } from "../../../core/platform/service-unavailable.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { ResultAssembler } from "../contract/large-result.js";
import {
  ByteBudget,
  FrameDecoder,
  encodeFrame,
  encodeJsonFrame,
} from "../contract/protocol.js";
import { ServicePathTooLongError } from "../contract/path-too-long.js";
import type { ServiceState } from "./state.js";

export function serviceEndpoint(state: ServiceState, instance: string): string {
  return process.platform === "win32"
    ? `\\\\.\\pipe\\zedbee-${instance}`
    : join(state.directory, "ipc");
}

/** Knowable before anything starts, so callers can choose to run without it. */
export function assertEndpointFits(state: ServiceState): void {
  if (
    process.platform !== "win32" &&
    Buffer.byteLength(serviceEndpoint(state, "")) >
      LIMITS.service.socketPathBytes
  )
    throw new ServicePathTooLongError();
}

interface ServiceConnectionOptions {
  readonly input: ByteBudget;
  readonly output: ByteBudget;
  /** Large replies this peer may retain; unshared by default. */
  readonly resultOutput?: ByteBudget;
  receive(value: unknown, release: () => void): void;
}

export class ServiceConnection {
  readonly decoder: FrameDecoder;
  private readonly writing = new Set<() => void>();
  private readonly results: ResultAssembler;
  private acceptResults = false;
  private sendingResults: Promise<void> = Promise.resolve();
  private readonly disconnected = new AbortController();
  private readonly output: ByteBudget;
  private readonly resultOutput: ByteBudget;
  constructor(
    readonly socket: Socket,
    { input, output, resultOutput, receive }: ServiceConnectionOptions,
  ) {
    this.output = output;
    this.resultOutput =
      resultOutput ?? new ByteBudget(LIMITS.service.retainedResultBytes);
    this.results = new ResultAssembler(
      new ByteBudget(LIMITS.service.resultBytes),
    );
    this.decoder = new FrameDecoder(
      input,
      LIMITS.service.handshakeFrameBytes,
      (value, release) => {
        if (this.acceptResults && this.results.accept(value, receive))
          release();
        else receive(value, release);
      },
    );
    socket.on("data", (chunk) => {
      try {
        if (typeof chunk === "string") throw new ServiceUnavailableError();
        this.decoder.push(chunk);
      } catch {
        socket.destroy();
      }
    });
    socket.on("error", () => {});
    socket.once("close", () => {
      this.decoder.close();
      this.results.close();
      this.disconnected.abort();
      for (const release of this.writing) release();
      this.writing.clear();
    });
  }
  send(value: unknown): Promise<void> {
    try {
      const frame = encodeFrame(value, this.decoder.limit);
      const release = this.output.reserve(frame.length);
      this.writing.add(release);
      return this.write(frame).finally(() => {
        release();
        this.writing.delete(release);
      });
    } catch (error) {
      return Promise.reject(error);
    }
  }
  private write(frame: Buffer): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket.write(frame, (error) => {
        if (error) reject(new ServiceUnavailableError());
        else resolve();
      });
    });
  }
  private async writeResultJson(json: string): Promise<void> {
    const frame = encodeJsonFrame(json);
    // Payload writes wait for room; control/error/ownership exchanges retain
    // a dedicated margin in the unchanged shared frame budget.
    const release = await this.output.acquire(
      frame.length,
      this.disconnected.signal,
      LIMITS.service.writeChunkBytes,
    );
    try {
      await this.write(frame);
    } finally {
      release();
    }
  }
  sendResult(value: unknown): Promise<void> {
    try {
      const json = JSON.stringify(value);
      if (json === undefined) throw new ServiceUnavailableError();
      const length = Buffer.byteLength(json);
      if (
        length > LIMITS.service.resultBytes ||
        this.decoder.limit !== LIMITS.service.frameBytes
      )
        throw new AnalyzerCapacityError("request");
      // Reserve the entire reply before sending anything, including while queued.
      // Chunk writes are sequential: at most one small encoded chunk is in flight.
      const release = this.resultOutput.reserve(length);
      const send = this.sendingResults
        .then(async () => {
          if (length <= LIMITS.service.frameBytes) {
            await this.writeResultJson(json);
            return;
          }
          const body = Buffer.from(json);
          await this.writeResultJson(
            JSON.stringify({ type: "result-start", bytes: length }),
          );
          for (
            let offset = 0;
            offset < length;
            offset += LIMITS.service.resultChunkBytes
          ) {
            await this.writeResultJson(
              JSON.stringify({
                type: "result-chunk",
                data: body
                  .subarray(offset, offset + LIMITS.service.resultChunkBytes)
                  .toString("base64"),
              }),
            );
          }
          await this.writeResultJson(JSON.stringify({ type: "result-end" }));
        })
        .finally(release);
      this.sendingResults = send.catch(() => {});
      return send;
    } catch (error) {
      return Promise.reject(error);
    }
  }
  authenticated(acceptResults = false): void {
    this.acceptResults = acceptResults;
    this.decoder.limit = LIMITS.service.frameBytes;
  }
  destroy(): void {
    this.socket.destroy();
  }
}

export async function listenPrivate(
  state: ServiceState,
  instance: string,
  accept: (socket: Socket) => void,
): Promise<Server> {
  assertEndpointFits(state);
  const endpoint = serviceEndpoint(state, instance);
  if (process.platform !== "win32") {
    try {
      const prior = await lstat(endpoint);
      if (!prior.isSocket() || prior.uid !== process.getuid!())
        throw new ServiceUnavailableError();
      // Caller holds the permanent kernel lock. No live owner may bind this name.
      await unlink(endpoint);
    } catch (error) {
      if (!isFileNotFound(error)) throw error;
    }
  }
  let restricted = false;
  const server = createServer({ pauseOnConnect: true }, (socket) => {
    if (!restricted) {
      socket.destroy();
      return;
    }
    accept(socket);
    socket.resume();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, resolve);
  });
  try {
    if (process.platform === "win32")
      (
        await import("../../../core/platform/windows/pipe.js")
      ).restrictWindowsPipe(endpoint);
    else {
      await chmod(endpoint, 0o600);
      const stat = await lstat(endpoint);
      if (
        !stat.isSocket() ||
        stat.uid !== process.getuid!() ||
        (stat.mode & 0o777) !== 0o600
      )
        throw new ServiceUnavailableError();
    }
    // Dispatch already accepted connections while the gate is closed. The
    // publication secret has not been written; no earlier peer knows it.
    await new Promise<void>((resolve) => setImmediate(resolve));
    restricted = true;
    return server;
  } catch (error) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw error;
  }
}
