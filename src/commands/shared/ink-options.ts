import { type TerminalPresentation } from "../../reports/presentation.js";
import type { ScanReport } from "../../scan/report.js";
import type { ScanEvent } from "../../checks/dispatch/events.js";
export interface FixPromptOptions {
  readonly width: number;
  readonly color: boolean;
  readonly animations: boolean;
  readonly signal?: AbortSignal;
  /** Opaque temporary report location, when a complete plan was persisted. */
  readonly reportPath?: string;
}

export interface InitPromptOptions {
  readonly signal?: AbortSignal;
  readonly projectPrettierTrustStored?: boolean;
  readonly width: number;
  readonly color: boolean;
  readonly animations: boolean;
  /** Deterministic render seam for tests; production resolves Ink's live size. */
  readonly terminalSize?: Readonly<{ columns: number; rows: number }>;
}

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
