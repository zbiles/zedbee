import { z } from "zod";
import {
  displayProse,
  DISPLAY_TEXT_LIMITS,
} from "../../../shared/display-text.js";
import { parseTemporaryReportMaxAge } from "../report-age.js";

export const checkSeveritySchema = z.enum(["off", "warn", "error"]).meta({
  description:
    "Whether a check is disabled, reports a warning, or blocks the commit.",
});

export const checkTimingSchema = z.enum(["relevant", "always"]).meta({
  description:
    "Run only when staged changes are relevant, or run for every scan.",
  default: "relevant",
});

export const positiveIntegerSchema = z.number().int().positive();
export const positiveSafeIntegerSchema = z.number().int().positive().safe();
export const percentageSchema = z.number().finite().min(0).max(100);

const REPORT_AGE_HELP =
  'Use a positive whole-number duration such as "30m", "24h", or "7d".';

export const temporaryReportMaxAgeSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,7}[mhd]$/u, REPORT_AGE_HELP)
  .refine(
    (value) => {
      try {
        parseTemporaryReportMaxAge(value);
        return true;
      } catch {
        return false;
      }
    },
    { message: REPORT_AGE_HELP },
  );

const safeDisplayProsePattern = /^(?!.*[\p{Cc}\p{Cf}\u2028\u2029]).*$/u;

export function safeBoundedDisplayProseSchema(field: string, max: number) {
  return z
    .string()
    .max(max)
    .regex(
      safeDisplayProsePattern,
      "Use one line of text without hidden or control characters",
    )
    .refine(
      (value) => {
        try {
          displayProse(value, field, { allowEmpty: true });
          return true;
        } catch {
          return false;
        }
      },
      { message: `Expected safe ${field} display text` },
    );
}

export function safeDisplayProseSchema(field: string) {
  return safeBoundedDisplayProseSchema(field, DISPLAY_TEXT_LIMITS.prose);
}
