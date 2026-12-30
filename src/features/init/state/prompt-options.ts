export interface InitPromptOptions {
  readonly signal?: AbortSignal;
  readonly projectPrettierTrustStored?: boolean;
  readonly width: number;
  readonly color: boolean;
  readonly animations: boolean;
  /** Deterministic render seam for tests; production resolves Ink's live size. */
  readonly terminalSize?: Readonly<{ columns: number; rows: number }>;
}
