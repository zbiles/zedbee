import type { ScanReport } from "../../reports/index.js";
import type { TerminalPresentation } from "../domain/report/presentation.js";
import type { ScanEvent } from "../../check-engine/index.js";

export interface InkRenderOptions {
  requestedFormat: "auto" | "ink";
  color: boolean;
  animations: boolean;
  width: number;
  signal?: AbortSignal;
}

/** Presentation observes controller-owned analysis and never prepares reports. */
export interface InkSession {
  update(event: ScanEvent): void;
  finish(report: ScanReport, presentation: TerminalPresentation): Promise<void>;
  close(): Promise<void>;
}
