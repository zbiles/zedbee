import { DAY, HOUR, MINUTE } from "../../shared/settings/units.js";
import { countNoun } from "../../shared/count-label.js";

const DURATION = /^([1-9][0-9]{0,7})([mhd])$/u;

const MULTIPLIERS = {
  m: MINUTE,
  h: HOUR,
  d: DAY,
} as const;

function parseDuration(value: string): {
  readonly amount: number;
  readonly unit: keyof typeof MULTIPLIERS;
  readonly milliseconds: number;
} {
  const match = DURATION.exec(value);
  if (match === null) {
    throw new TypeError("Invalid temporary report maximum age");
  }
  const amount = Number(match[1]);
  const unit = match[2] as keyof typeof MULTIPLIERS;
  const milliseconds = amount * MULTIPLIERS[unit];
  if (!Number.isSafeInteger(milliseconds)) {
    throw new TypeError("Invalid temporary report maximum age");
  }
  return { amount, unit, milliseconds };
}

export function parseTemporaryReportMaxAge(value: string): number {
  return parseDuration(value).milliseconds;
}

export function formatTemporaryReportMaxAge(value: string): string {
  const { amount, unit } = parseDuration(value);
  const labels = {
    m: countNoun(amount, "minute"),
    h: countNoun(amount, "hour"),
    d: countNoun(amount, "day"),
  } as const;
  return `${amount} ${labels[unit]}`;
}
