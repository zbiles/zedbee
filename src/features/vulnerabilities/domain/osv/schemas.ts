import { z } from "zod";

const boundedText = z.string().min(1).max(8_192);
const idText = z.string().min(1).max(256);

const batchVulnerabilitySchema = z.object({
  id: idText,
  modified: boundedText.optional(),
});

export const batchResponseSchema = z.object({
  results: z
    .array(
      z.object({
        vulns: z.array(batchVulnerabilitySchema).max(10_000).optional(),
        next_page_token: z.string().min(1).max(2_048).optional(),
      }),
    )
    .max(1_000),
});

const rangeEventSchema = z.object({
  introduced: boundedText.optional(),
  fixed: boundedText.optional(),
  last_affected: boundedText.optional(),
  limit: boundedText.optional(),
});

export const advisoryResponseSchema = z.object({
  id: idText,
  affected: z
    .array(
      z.object({
        package: z.object({
          name: boundedText,
          ecosystem: boundedText,
        }),
        ranges: z
          .array(
            z.object({
              type: boundedText,
              events: z.array(rangeEventSchema).max(10_000),
            }),
          )
          .max(1_000)
          .optional(),
        versions: z.array(boundedText).max(10_000).optional(),
      }),
    )
    .max(10_000),
  // Each database fills this in its own way. GitHub, the source of nearly all npm
  // advisories, rates them; an advisory without a known rating is still valid.
  database_specific: z
    .object({ severity: z.enum(["LOW", "MODERATE", "HIGH", "CRITICAL"]) })
    .optional()
    .catch(undefined),
});

export type ParsedBatchResponse = z.infer<typeof batchResponseSchema>;
export type ParsedAdvisoryResponse = z.infer<typeof advisoryResponseSchema>;
