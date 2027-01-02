import { z } from "zod";
import { positiveSafeIntegerSchema } from "./primitives.js";

const durationSchema = z
  .string()
  .regex(
    /^[1-9][0-9]*(ms|s|m|h)$/u,
    'Use a whole-number duration such as "500ms", "30s", "5m" or "1h"',
  );

export const gitSchema = z
  .object({
    warnAfter: durationSchema.optional().meta({
      description:
        "Say a Git command is still running after this whole-number duration ending in ms, s, m, or h.",
    }),
    timeout: durationSchema.optional().meta({
      description:
        "Stop a Git command after this whole-number duration ending in ms, s, m, or h.",
    }),
    maxOutputBytes: positiveSafeIntegerSchema.optional().meta({
      description: "Stop a Git command that prints more than this many bytes.",
    }),
  })
  .strict();
