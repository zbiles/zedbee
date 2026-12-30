import { LIMITS } from "../../../../shared/settings/limits.js";
import {
  AnalyzerCapacityError,
  analyzerRequestRetentionBytes,
} from "./envelope.js";
import { validateAnalyzerRequest, type AnalyzerRequest } from "./protocol.js";

/** Bounds how many jobs, and how much request data, are held at once. */
export class JobAdmission {
  private jobs = 0;
  private bytes = 0;

  /** Returns a private validated copy of the request, or throws. */
  admit(request: AnalyzerRequest): {
    readonly request: AnalyzerRequest;
    readonly retainedBytes: number;
  } {
    if (this.jobs >= 64) throw new AnalyzerCapacityError("job");
    let retainedBytes: number;
    try {
      retainedBytes = analyzerRequestRetentionBytes(request);
      if (this.bytes + retainedBytes > LIMITS.analyzerJobs.requestBytes)
        throw new AnalyzerCapacityError("request");
      request = structuredClone(request);
      validateAnalyzerRequest(request);
    } catch (error) {
      throw error instanceof AnalyzerCapacityError
        ? error
        : new TypeError("Invalid analyzer request");
    }
    this.jobs++;
    this.bytes += retainedBytes;
    return { request, retainedBytes };
  }

  release(retainedBytes: number): void {
    this.jobs--;
    this.bytes -= retainedBytes;
  }
}
