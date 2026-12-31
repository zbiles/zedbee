let worker = false;

export function markAnalyzerWorker(): void {
  worker = true;
}

/** Nested CLI children stay inside the supervisor-owned process group. */
export function isAnalyzerWorker(): boolean {
  return worker;
}
