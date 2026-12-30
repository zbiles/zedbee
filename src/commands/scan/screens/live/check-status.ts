import type { ScanEvent } from "../../../../checks/dispatch/events.js";
import { checkLabel } from "../../../../reports/sections/check-label.js";
import type { ThemeTone } from "../../../../terminal/theme.js";

export type LiveStatus =
  "QUEUED" | "RUNNING" | "PASS" | "WARN" | "FAIL" | "SKIPPED" | "INCOMPLETE";

export interface CheckState {
  id: string;
  status: LiveStatus;
  startedAt?: number;
}

const STATUS_TONES: Readonly<Record<LiveStatus, ThemeTone>> = {
  QUEUED: "muted",
  RUNNING: "pass",
  PASS: "pass",
  WARN: "warning",
  FAIL: "failure",
  SKIPPED: "muted",
  INCOMPLETE: "warning",
};

const STATUS_ICONS: Readonly<Record<Exclude<LiveStatus, "RUNNING">, string>> = {
  QUEUED: "·",
  PASS: "✓",
  WARN: "!",
  FAIL: "×",
  SKIPPED: "−",
  INCOMPLETE: "!",
};

const SPINNER_FRAMES = [
  "⠋",
  "⠙",
  "⠹",
  "⠸",
  "⠼",
  "⠴",
  "⠦",
  "⠧",
  "⠇",
  "⠏",
] as const;

/** When the dashboard is drawn, and whether running checks move. */
export interface LiveClock {
  readonly now: number;
  readonly elapsedMs: number;
  readonly animations: boolean;
}

export function stateLabel({
  checkId,
  target,
}: Pick<ScanEvent, "checkId" | "target">): string {
  const humanCheck = checkLabel(checkId);
  return target === "." ? humanCheck : `${humanCheck} · ${target}`;
}

export function statusTone(status: LiveStatus): ThemeTone {
  return STATUS_TONES[status];
}

export function secondsText(milliseconds: number): string {
  return `${(milliseconds / 1000).toFixed(1)}s`;
}

export function runningIcon(
  { animations, elapsedMs }: LiveClock,
  index: number,
): string {
  return animations
    ? SPINNER_FRAMES[
        Math.floor((elapsedMs + index * 45) / 80) % SPINNER_FRAMES.length
      ]!
    : "●";
}

export function statusIcon(
  status: LiveStatus,
  clock: LiveClock,
  index: number,
): string {
  return status === "RUNNING"
    ? runningIcon(clock, index)
    : STATUS_ICONS[status];
}

export function statusText(
  state: CheckState,
  { now, animations }: LiveClock,
): string {
  if (state.status !== "RUNNING") return state.status.toLowerCase();
  const duration = secondsText(Math.max(0, now - (state.startedAt ?? now)));
  return animations ? duration : `running ${duration}`;
}
