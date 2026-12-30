/** A slowdown counts only when it exceeds both parts of its limit. */
const PHASE_LIMIT = { ratio: 1.25, milliseconds: 250 };
const SNAPSHOT_LIMIT = { ratio: 1.1, milliseconds: 100 };

function exceeds(limit, before, after) {
  return after > before * limit.ratio && after - before > limit.milliseconds;
}

export function isPhaseRegression(beforeMs, afterMs) {
  return exceeds(PHASE_LIMIT, beforeMs, afterMs);
}

export function isSnapshotRegression(beforeMs, afterMs) {
  return exceeds(SNAPSHOT_LIMIT, beforeMs, afterMs);
}
