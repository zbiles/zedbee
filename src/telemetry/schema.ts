import { LIMITS } from "../settings/limits.js";
import { z } from "zod";
import { allowedFindingRule } from "./finding-rules.js";

// Self-contained wire contract, also vendored and checked by the private collector.
export const TELEMETRY_CHECK_IDS = [
  "formatting",
  "lint",
  "types",
  "cyclomaticComplexity",
  "readabilityComplexity",
  "structuralSecurity",
  "secrets",
  "duplication",
  "dependencyArchitecture",
  "deadCode",
  "reactCorrectness",
  "reactAccessibility",
  "vulnerabilities",
] as const;
export type TelemetryCheckId = (typeof TELEMETRY_CHECK_IDS)[number];
export function isTelemetryCheckId(value: string): value is TelemetryCheckId {
  return (TELEMETRY_CHECK_IDS as readonly string[]).includes(value);
}
export const TELEMETRY_COMMANDS = [
  "scan",
  "fix",
  "init",
  "checks",
  "doctor",
] as const;
export const TELEMETRY_EVENTS = [
  "scan_started",
  "scan_finished",
  "fix_finished",
  "setup_finished",
  "command_finished",
] as const;
const count = z.number().int().min(0).max(LIMITS.telemetry.count);
const identity = z.string().uuid();
const unique = <T>(values: T[]) => new Set(values).size === values.length;
const checkIds = z.array(z.enum(TELEMETRY_CHECK_IDS)).max(13).refine(unique);
const telemetryV1EventFields = z.strictObject({
  schema_version: z.literal(1),
  event: z.enum(TELEMETRY_EVENTS),
  event_id: identity,
  run_id: identity,
  timestamp: z.string().datetime(),
  version: z
    .string()
    .max(80)
    .regex(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?$/u),
  os: z.enum(["darwin", "linux", "win32", "other"]),
  arch: z.enum(["x64", "arm64", "ia32", "arm", "other"]),
  node_major: z.number().int().min(1).max(1000),
  command: z.enum(TELEMETRY_COMMANDS),
  environment: z.enum(["ci", "ci_not_detected"]),
  invocation_source: z.enum(["git_hook", "unspecified"]),
  installation_id: identity.optional(),
  ci_execution_id: identity.optional(),
  ci_provider: z
    .enum(["github_actions", "gitlab_ci", "generic", "unknown"])
    .optional(),
  scan_mode: z.enum(["staged", "base"]).optional(),
  output_format: z.enum(["auto", "ink", "text", "json", "sarif"]).optional(),
  outcome: z
    .enum([
      "pass",
      "blocked",
      "incomplete",
      "cancelled",
      "completed",
      "preview",
      "applied",
    ])
    .optional(),
  duration_ms: z
    .number()
    .int()
    .min(0)
    .max(LIMITS.telemetry.durationMs)
    .optional(),
  empty_input: z.boolean().optional(),
  check_ids: checkIds.optional(),
  enabled_check_ids: checkIds.optional(),
  finding_count: count.optional(),
  applied_count: count.optional(),
  skipped_count: count.optional(),
  profile: z.enum(["fast", "recommended", "thorough", "custom"]).optional(),
  hook: z
    .enum([
      "auto",
      "tracked",
      "husky",
      "lefthook",
      "simple-git-hooks",
      "raw",
      "none",
      "custom",
    ])
    .optional(),
});
type TelemetryV1Fields = z.infer<typeof telemetryV1EventFields>;

const EVENT_COMMANDS: Record<string, readonly TelemetryCommand[]> = {
  scan_started: ["scan"],
  scan_finished: ["scan"],
  fix_finished: ["fix"],
  setup_finished: ["init"],
  command_finished: ["checks", "doctor"],
};

const EVENT_OUTCOMES: Record<string, readonly string[]> = {
  scan_finished: ["pass", "blocked", "incomplete", "cancelled"],
  fix_finished: ["preview", "applied", "incomplete", "cancelled"],
  setup_finished: ["completed", "preview", "cancelled", "incomplete"],
  command_finished: ["completed", "incomplete", "cancelled"],
};

function hasValidIdentity(event: TelemetryV1Fields): boolean {
  if (event.environment === "ci") {
    return Boolean(
      event.ci_execution_id && event.ci_provider && !event.installation_id,
    );
  }
  return Boolean(
    event.installation_id && !event.ci_execution_id && !event.ci_provider,
  );
}

function hasMatchingCommand(event: TelemetryV1Fields): boolean {
  const commands = EVENT_COMMANDS[event.event];
  if (!commands) return false;
  return commands.includes(event.command);
}

function hasTimingFields(event: TelemetryV1Fields): boolean {
  if (event.event === "scan_started") {
    return (
      event.outcome === undefined &&
      event.duration_ms === undefined &&
      event.scan_mode !== undefined
    );
  }
  return event.outcome !== undefined && event.duration_ms !== undefined;
}

function hasAllowedOutcome(event: TelemetryV1Fields): boolean {
  if (event.outcome === undefined) return true;
  const outcomes = EVENT_OUTCOMES[event.event];
  if (!outcomes) return false;
  return outcomes.includes(event.outcome);
}

function hasOnlyScanFieldsOnScan(event: TelemetryV1Fields): boolean {
  if (event.command !== "scan") {
    return (
      event.scan_mode === undefined &&
      event.empty_input === undefined &&
      event.finding_count === undefined &&
      event.enabled_check_ids === undefined
    );
  }
  return true;
}

function hasOnlyFixFieldsOnFix(event: TelemetryV1Fields): boolean {
  if (event.command !== "fix") {
    return (
      event.applied_count === undefined && event.skipped_count === undefined
    );
  }
  return true;
}

function hasOnlyHookOnInit(event: TelemetryV1Fields): boolean {
  if (event.command !== "init") return event.hook === undefined;
  return true;
}

const V1_EVENT_RULES = [
  hasValidIdentity,
  hasMatchingCommand,
  hasTimingFields,
  hasAllowedOutcome,
  hasOnlyScanFieldsOnScan,
  hasOnlyFixFieldsOnFix,
  hasOnlyHookOnInit,
] as const;

export const telemetryV1EventSchema = telemetryV1EventFields.superRefine(
  (event, ctx) => {
    for (const rule of V1_EVENT_RULES) {
      if (!rule(event)) {
        ctx.addIssue({
          code: "custom",
          message: "Invalid telemetry contract",
        });
      }
    }
  },
);
export type TelemetryV1Event = z.infer<typeof telemetryV1EventSchema>;

export const AI_TOOLS = ["claude_code", "codex", "cursor"] as const;
export function callerAiToolFields(
  candidates: readonly (typeof AI_TOOLS)[number][],
): {
  caller_ai_tool: (typeof AI_TOOLS)[number] | "unknown" | "ambiguous";
  caller_ai_tool_source: "none" | "environment_hint";
} {
  return {
    caller_ai_tool:
      candidates.length === 0
        ? "unknown"
        : candidates.length === 1
          ? candidates[0]!
          : "ambiguous",
    caller_ai_tool_source: candidates.length ? "environment_hint" : "none",
  };
}
const toolIds = z.array(z.enum(AI_TOOLS)).max(3).refine(unique);
export const findingGroupSchema = z
  .strictObject({
    check_id: z.enum(TELEMETRY_CHECK_IDS),
    rule_id: z.string().max(128),
    severity: z.enum(["info", "warning", "error"]),
    count: count.min(1),
  })
  .refine(
    (row) => allowedFindingRule(row.check_id, row.rule_id),
    "Unapproved finding rule",
  );
export const scanDetailsSchema = z
  .strictObject({
    finding_breakdown_version: z.literal(1),
    finding_breakdown_status: z.enum(["complete", "truncated", "unavailable"]),
    finding_groups: z.array(findingGroupSchema).max(256).optional(),
    finding_unmapped_count: count.optional(),
    finding_omitted_count: count.optional(),
    finding_counts_clipped: z.boolean().optional(),
    completed_check_ids: checkIds.optional(),
    ai_detection_version: z.literal(1),
    caller_ai_tool: z.enum([...AI_TOOLS, "unknown", "ambiguous"]),
    caller_ai_tool_candidates: toolIds,
    caller_ai_tool_source: z.enum(["none", "environment_hint"]),
    detected_ai_tools: toolIds,
    generic_agent_instructions_detected: z.boolean(),
    repo_ai_detection_status: z.enum(["complete", "partial", "unavailable"]),
  })
  .superRefine((details, ctx) => {
    const invalid = () =>
      ctx.addIssue({ code: "custom", message: "Invalid scan detail contract" });
    const fields = [
      details.finding_groups,
      details.finding_unmapped_count,
      details.finding_omitted_count,
      details.finding_counts_clipped,
      details.completed_check_ids,
    ];
    if (details.finding_breakdown_status === "unavailable") {
      if (fields.some((value) => value !== undefined)) invalid();
    } else {
      if (fields.some((value) => value === undefined)) invalid();
      if (
        details.finding_breakdown_status === "complete" &&
        (details.finding_unmapped_count !== 0 ||
          details.finding_omitted_count !== 0 ||
          details.finding_counts_clipped !== false)
      )
        invalid();
      const keys =
        details.finding_groups?.map((row) =>
          JSON.stringify([row.check_id, row.rule_id, row.severity]),
        ) ?? [];
      if (!unique(keys)) invalid();
      if (
        details.finding_breakdown_status === "truncated" &&
        !details.finding_counts_clipped &&
        details.finding_unmapped_count === 0 &&
        details.finding_omitted_count === 0
      )
        invalid();
    }
    const expected = callerAiToolFields(details.caller_ai_tool_candidates);
    if (
      details.caller_ai_tool !== expected.caller_ai_tool ||
      details.caller_ai_tool_source !== expected.caller_ai_tool_source
    )
      invalid();
    if (new TextEncoder().encode(JSON.stringify(details)).byteLength > 16_384)
      invalid();
  });
export type ScanDetails = z.infer<typeof scanDetailsSchema>;
export type FindingGroup = z.infer<typeof findingGroupSchema>;
export const SCAN_DETAIL_KEYS = Object.keys(
  scanDetailsSchema.shape,
) as (keyof ScanDetails)[];
const telemetryV2EventSchema = z
  .strictObject({
    ...telemetryV1EventFields.shape,
    ...scanDetailsSchema.shape,
    schema_version: z.literal(2),
    event: z.literal("scan_finished"),
    command: z.literal("scan"),
  })
  .superRefine((event, ctx) => {
    const legacy = Object.fromEntries(
      Object.keys(telemetryV1EventFields.shape).map((key) => [
        key,
        event[key as keyof typeof event],
      ]),
    );
    legacy.schema_version = 1;
    const details = Object.fromEntries(
      SCAN_DETAIL_KEYS.map((key) => [key, event[key]]),
    );
    const invalid = () =>
      ctx.addIssue({
        code: "custom",
        message: "Invalid enriched scan contract",
      });
    if (
      !telemetryV1EventSchema.safeParse(legacy).success ||
      !scanDetailsSchema.safeParse(details).success
    )
      invalid();
    if (event.finding_breakdown_status === "unavailable") {
      if (event.finding_count !== undefined) invalid();
    } else if (event.finding_count === undefined) invalid();
    else if (event.finding_counts_clipped) {
      if (event.finding_count !== LIMITS.telemetry.count) invalid();
    } else if (
      (event.finding_groups ?? []).reduce(
        (total, row) => total + row.count,
        0,
      ) +
        (event.finding_unmapped_count ?? 0) +
        (event.finding_omitted_count ?? 0) !==
      event.finding_count
    )
      invalid();
  });
const milliseconds = z.number().int().min(0).max(LIMITS.telemetry.durationMs);
export const INCOMPLETE_CODES = [
  "other",
  "SECRET_FILE_TOO_LARGE",
  "SECRET_FILE_INVALID_UTF8",
  "SECRET_FILE_UNSAFE",
  "SECRETLINT_ANALYSIS_FAILED",
  "TYPED_LINT_PROJECT_MISMATCH",
  "TYPESCRIPT_PROJECT_MISMATCH",
  "ADAPTER_RESULT_INVALID",
  "CHECK_DISPATCH_FAILED",
  "SNAPSHOT_CLEANUP_FAILED",
  "COMPLEXITY_FILE_ANALYSIS_FAILED",
  "STRUCTURAL_SECURITY_PARSE_FAILED",
  "ANALYZER_SERVICE_UNAVAILABLE",
] as const;
export const performanceTelemetrySchema = z.strictObject({
  performance_version: z.literal(1),
  performance_status: z.enum(["complete", "partial", "unavailable"]),
  changed_file_count_bucket: z.enum([
    "0",
    "1",
    "2-5",
    "6-20",
    "21-100",
    "101+",
    "unknown",
  ]),
  change_category: z.enum([
    "non_source",
    "source",
    "configuration_or_dependency",
    "mixed",
    "unknown",
  ]),
  execution_mode: z.enum(["service", "local", "none", "unknown"]),
  worker_count: z.union([z.literal(1), z.literal(2), z.literal(4)]).optional(),
  check_performance: z
    .array(
      z.strictObject({
        check_id: z.enum(TELEMETRY_CHECK_IDS),
        task_count: count,
        elapsed_sum_ms: milliseconds,
        elapsed_max_ms: milliseconds,
        queue_sum_ms: milliseconds.optional(),
        queue_max_ms: milliseconds.optional(),
        worker_sum_ms: milliseconds.optional(),
        worker_max_ms: milliseconds.optional(),
        cache_hits: count,
        cache_misses: count,
        cache_bypasses: count,
      }),
    )
    .max(13)
    .refine(
      (rows) => new Set(rows.map((r) => r.check_id)).size === rows.length,
    ),
  incomplete_reasons: z
    .array(
      z.strictObject({
        check_id: z.enum([...TELEMETRY_CHECK_IDS, "zedbee"]),
        code: z.enum(INCOMPLETE_CODES),
        count,
      }),
    )
    .max(26),
  incomplete_reasons_omitted: count,
});
export type ScanPerformanceTelemetry = z.infer<
  typeof performanceTelemetrySchema
>;
const telemetryV3EventSchema = z
  .strictObject({
    ...telemetryV2EventSchema.shape,
    ...performanceTelemetrySchema.shape,
    schema_version: z.literal(3),
  })
  .superRefine((event, ctx) => {
    const {
      performance_version,
      performance_status,
      changed_file_count_bucket,
      change_category,
      execution_mode,
      worker_count,
      check_performance,
      incomplete_reasons,
      incomplete_reasons_omitted,
      ...legacy
    } = event;
    if (
      !telemetryV2EventSchema.safeParse({ ...legacy, schema_version: 2 })
        .success
    )
      ctx.addIssue({
        code: "custom",
        message: "Invalid enriched scan contract",
      });
  });
export const telemetryEventSchema = z.union([
  telemetryV1EventSchema,
  telemetryV2EventSchema,
  telemetryV3EventSchema,
]);
export type TelemetryEvent = z.infer<typeof telemetryEventSchema>;
export type TelemetryCommand = (typeof TELEMETRY_COMMANDS)[number];
export const telemetryBatchSchema = z.strictObject({
  events: z.array(telemetryEventSchema).min(1).max(20),
});
