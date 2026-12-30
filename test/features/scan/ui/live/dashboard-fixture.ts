import type { ScanEvent } from "../../../../../src/features/check-engine/domain/dispatch/events.js";

export const events: ScanEvent[] = [
  { type: "check-queued", checkId: "formatting", target: ".", timestamp: 1 },
  { type: "check-running", checkId: "formatting", target: ".", timestamp: 2 },
  {
    type: "check-completed",
    checkId: "formatting",
    target: ".",
    timestamp: 5,
    result: {
      checkId: "formatting",
      status: "completed",
      durationMs: 3,
      findings: [],
    },
  },
  { type: "check-queued", checkId: "types", target: ".", timestamp: 3 },
  { type: "check-running", checkId: "types", target: ".", timestamp: 4 },
  { type: "check-queued", checkId: "secrets", target: ".", timestamp: 5 },
];
