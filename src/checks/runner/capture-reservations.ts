import { captureAnalysisSources } from "../../project/capture-sources.js";
import { exportAnalysisSourceCapture } from "../../project/source-transport.js";
import type { AnalysisSourceSelection } from "../../project/capture-sources.js";
import type { LocalSession } from "./local-session.js";

/**
 * Parent captures reserve 128 MiB each for source, metadata and staging.
 * Slots add 384 MiB parser + 128 MiB capture estimates. These limits cover
 * retained data, not engine RSS or currently executing engine allocations.
 */
export class CaptureReservations {
  private reserved = 0;

  constructor(private readonly limit: number) {}

  /** Captures the selected sources unless every reservation is taken. */
  async attach(
    session: LocalSession,
    selections: readonly AnalysisSourceSelection[],
  ): Promise<void> {
    if (this.reserved >= this.limit) return;
    this.reserved++;
    try {
      session.capture = await captureAnalysisSources(selections);
      if (session.capture)
        session.transport = exportAnalysisSourceCapture(session.capture);
      if (!session.transport) {
        await session.capture?.close();
        session.capture = undefined;
      }
    } finally {
      if (!session.capture) this.reserved--;
    }
  }

  async detach(session: LocalSession): Promise<void> {
    session.transport = undefined;
    const capture = session.capture;
    session.capture = undefined;
    try {
      await capture?.close();
    } finally {
      if (capture) this.reserved--;
    }
  }
}
