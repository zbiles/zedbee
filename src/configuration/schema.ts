export { CHECK_IDS, type CheckId } from "../catalog/check-ids.js";
import { z } from "zod";
import { checksSchema } from "./schema/checks.js";
import { policyOverrideSchema, pathExclusionsSchema } from "./schema/paths.js";
import { gitSchema } from "./schema/git.js";
import { reportingSchema } from "./schema/reporting.js";

/** The version of the settings file this release reads and writes. */
export const CONFIG_VERSION = 2;

export const PROFILE_IDS = ["fast", "recommended", "thorough"] as const;

export type ProfileId = (typeof PROFILE_IDS)[number];

export const configFileSchema = z
  .object({
    $schema: z.string().optional().meta({
      description:
        "Optional editor schema reference, usually ./node_modules/zedbee/schema/zedbee.schema.json.",
    }),
    schemaVersion: z.literal(CONFIG_VERSION).meta({
      description: "Configuration format version.",
      default: CONFIG_VERSION,
    }),
    profile: z.enum(PROFILE_IDS).optional().meta({
      description:
        "Base check suite. Per-check settings below override the selected profile.",
      default: "recommended",
    }),
    checks: checksSchema.optional().meta({
      description:
        "Repository-wide check policies, using severity shorthand or a policy object.",
      default: {},
    }),
    overrides: z.array(policyOverrideSchema).optional().meta({
      description:
        "Ordered file-scoped policy patches. Later matching overrides take precedence.",
      default: [],
    }),
    exclusions: pathExclusionsSchema.optional().meta({
      description:
        "Ordered repository/path-scoped check suppressions for matching paths.",
      default: [],
    }),
    reporting: reportingSchema.optional(),
    git: gitSchema.optional().meta({
      description: "Optional limits for the Git commands a scan runs.",
    }),
    failOnIncomplete: z.boolean().optional().meta({
      description:
        "Block the commit when a configured check cannot complete reliably.",
      default: true,
    }),
  })
  .strict()
  .meta({
    title: "Zedbee configuration",
    description:
      "Versioned policy for Zedbee diff-aware JavaScript and TypeScript pre-commit scans.",
  });

export type ConfigFile = z.infer<typeof configFileSchema>;
