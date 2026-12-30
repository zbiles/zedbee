import { z } from "zod";
import {
  positiveSafeIntegerSchema,
  temporaryReportMaxAgeSchema,
  safeDisplayProseSchema,
} from "./primitives.js";

export const reportingSchema = z
  .object({
    diagnosticMessages: z.enum(["contextual", "source-free"]).optional().meta({
      default: "contextual",
      description:
        "Managed diagnostic messages include reviewed source names locally, or source-free explanations for sharing. Source excerpts and project ESLint permissions are separate.",
    }),
    projectEslintMessages: z.enum(["redacted", "full"]).optional().meta({
      default: "redacted",
      description:
        "Project ESLint diagnostic messages are redacted unless full messages are selected and separately permitted locally.",
    }),
    sourceExcerpts: z.enum(["never", "interactive", "always"]).optional().meta({
      description:
        "Include exact staged source excerpts never, only in Ink, or in every report format.",
      default: "interactive",
    }),
    terminalFindingLimit: z
      .union([positiveSafeIntegerSchema, z.literal("all")])
      .optional()
      .meta({
        description:
          'Maximum findings presented automatically in terminal output; use "all" to present every finding.',
        default: 25,
      }),
    temporaryReportMaxAge: temporaryReportMaxAgeSchema.optional().meta({
      description:
        'Maximum temporary-report age as a whole-number duration ending in "m", "h", or "d".',
      default: "24h",
    }),
    agentGuidance: z
      .object({
        opening: safeDisplayProseSchema("agent guidance opening").optional(),
        nextStep: safeDisplayProseSchema("agent guidance next step").optional(),
      })
      .strict()
      .optional()
      .meta({
        description:
          "Optional terminal-safe guidance for agents reviewing automatic scan results.",
      }),
  })
  .strict();

const resourceDurationSchema = z
  .string()
  .regex(/^[1-9][0-9]*(ms|s|m|h)$/u)
  .meta({
    description: "Positive whole-number duration ending in ms, s, m, or h.",
  });

export const resourcesSchema = z
  .object({
    git: z
      .object({
        softTimeout: resourceDurationSchema.optional(),
        hardTimeout: resourceDurationSchema.optional(),
        outputLimitBytes: positiveSafeIntegerSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
