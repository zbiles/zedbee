import { hasOnlyFields } from "../../../shared/is-record.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { AnalyzerCapacityError } from "../../../checks/runner/envelope.js";
import { type ByteBudget, decodeJson } from "./protocol.js";
import { ServiceUnavailableError } from "../../../core/platform/service-unavailable.js";

export class ResultAssembler {
  private body: Buffer | undefined;
  private offset = 0;
  private release: (() => void) | undefined;
  constructor(private readonly budget: ByteBudget) {}

  accept(
    value: unknown,
    receive: (value: unknown, release: () => void) => void,
  ): boolean {
    if (
      !hasOnlyFields(value, ["type", "bytes", "data"]) ||
      typeof value.type !== "string" ||
      !value.type.startsWith("result-")
    )
      return false;
    if (
      value.type === "result-start" &&
      hasOnlyFields(value, ["type", "bytes"])
    )
      this.start(value.bytes);
    else if (
      value.type === "result-chunk" &&
      hasOnlyFields(value, ["type", "data"])
    )
      this.append(value.data);
    else if (value.type === "result-end" && hasOnlyFields(value, ["type"]))
      this.finish(receive);
    else throw new ServiceUnavailableError();
    return true;
  }
  private start(bytes: unknown): void {
    if (this.body || !Number.isSafeInteger(bytes) || (bytes as number) <= 0)
      throw new ServiceUnavailableError();
    if ((bytes as number) > LIMITS.service.resultBytes)
      throw new AnalyzerCapacityError("request");
    this.release = this.budget.reserve(bytes as number);
    this.body = Buffer.allocUnsafe(bytes as number);
    this.offset = 0;
  }
  private append(data: unknown): void {
    if (
      !this.body ||
      typeof data !== "string" ||
      !data.length ||
      data.length > Math.ceil(LIMITS.service.resultChunkBytes / 3) * 4
    )
      throw new ServiceUnavailableError();
    const chunk = Buffer.from(data, "base64");
    if (
      !chunk.length ||
      chunk.length > LIMITS.service.resultChunkBytes ||
      chunk.toString("base64") !== data ||
      this.offset + chunk.length > this.body.length
    )
      throw new ServiceUnavailableError();
    chunk.copy(this.body, this.offset);
    this.offset += chunk.length;
  }
  private finish(receive: (value: unknown, release: () => void) => void): void {
    if (!this.body || this.offset !== this.body.length)
      throw new ServiceUnavailableError();
    const body = this.body,
      release = this.release!;
    this.body = undefined;
    this.release = undefined;
    this.offset = 0;
    try {
      receive(decodeJson(body), release);
    } catch (error) {
      release();
      throw error;
    }
  }

  close(): void {
    this.release?.();
    this.release = undefined;
    this.body = undefined;
    this.offset = 0;
  }
}
