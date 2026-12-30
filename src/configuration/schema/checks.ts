import { z } from "zod";

import { accessibilitySettingsSchema } from "../checks/accessibility.js";
import { duplicationSettingsSchema } from "../checks/duplication.js";
import {
  type RuleCheckId,
  validateManagedRuleConfiguration,
  ManagedRuleConfigurationError,
} from "../checks/eslint-rules.js";
import {
  FORMATTING_ENGINES,
  formattingSettingsSchema,
} from "../checks/formatting.js";
import {
  checkSeveritySchema,
  checkTimingSchema,
  positiveIntegerSchema,
  percentageSchema,
} from "./primitives.js";

const commonPolicyFields = {
  severity: checkSeveritySchema.optional(),
  when: checkTimingSchema.optional(),
} as const;

const eslintRuleSeveritySchema = z.union([
  checkSeveritySchema,
  z.literal(0),
  z.literal(1),
  z.literal(2),
]);

const eslintRuleConfigurationSchema = z
  .union([
    eslintRuleSeveritySchema,
    z.tuple([eslintRuleSeveritySchema]).rest(z.unknown()),
  ])
  .meta({
    description:
      'ESLint rule severity ("off", "warn", "error", 0, 1, 2) or [severity, ...options].',
  });

const eslintRuleSettingsSchema = z
  .record(z.string().min(1), eslintRuleConfigurationSchema)
  .meta({
    description:
      "Managed rule overrides for known core, TypeScript ESLint, React, Hooks, or JSX accessibility rule IDs.",
  });

const simplePolicyObjectSchema = z.object(commonPolicyFields).strict();

function rulePolicyObjectSchema(checkId: RuleCheckId) {
  return z
    .object({
      ...commonPolicyFields,
      rules: eslintRuleSettingsSchema.optional(),
      ...(checkId === "reactAccessibility"
        ? { settings: accessibilitySettingsSchema.optional() }
        : {}),
      ...(checkId === "lint"
        ? {
            engine: z.enum(["managed", "project"]).optional().meta({
              default: "managed",
              description:
                "Managed ESLint by default; project ESLint is experimental and requires separate trust.",
            }),
            typeInformation: z
              .enum(["required", "when-available"])
              .optional()
              .meta({
                description:
                  'Require a TypeScript project or use basic lint when project information is unavailable. Defaults to "required".',
                default: "required",
              }),
          }
        : {}),
    })
    .strict()
    .superRefine((policy, context) => {
      if (policy.rules === undefined) return;
      try {
        validateManagedRuleConfiguration(checkId, policy.rules);
      } catch (error) {
        context.addIssue({
          code: "custom",
          message: error instanceof Error ? error.message : "Invalid rules",
          path:
            error instanceof ManagedRuleConfigurationError &&
            error.ruleId !== undefined
              ? ["rules", error.ruleId]
              : ["rules"],
        });
      }
    });
}

function complexityPolicyObjectSchema(defaultMaximum: number) {
  return z
    .object({
      ...commonPolicyFields,
      max: positiveIntegerSchema.optional().meta({
        description: "Maximum allowed complexity score.",
        default: defaultMaximum,
      }),
      blockWorsening: z.boolean().optional().meta({
        description:
          "Block newly introduced or increased complexity above the configured maximum.",
        default: true,
      }),
    })
    .strict();
}

const duplicationPolicyObjectSchema = z
  .object({
    ...commonPolicyFields,
    threshold: percentageSchema.optional().meta({
      description: "Maximum allowed duplicated-code percentage from 0 to 100.",
      default: 5,
    }),
    settings: duplicationSettingsSchema.partial().strict().optional(),
  })
  .strict();

const formattingPolicyObjectSchema = z
  .object({
    ...commonPolicyFields,
    engine: z.enum(FORMATTING_ENGINES).optional().meta({
      description:
        'Formatting engine: "managed" uses Zedbee\'s bundled Prettier with managed settings; "project" uses the selected project\'s installed Prettier, configuration, and plugins.',
      default: "managed",
    }),
    settings: formattingSettingsSchema.partial().strict().optional(),
    /** Authorship marker; resolved policy drops it. It exists so `zedbee init`
     * can replace only what it wrote without deleting hand-authored policy. */
    generated: z.literal("prettier-copy").optional(),
  })
  .strict()
  .superRefine((policy, context) => {
    if (policy.engine === "project" && policy.settings !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["settings"],
        message:
          'Managed formatting settings cannot be combined with engine "project". Remove the settings or use engine "managed".',
      });
    }
  });

const vulnerabilityPolicyObjectSchema = z
  .object({
    ...commonPolicyFields,
    onUnavailable: z.enum(["block", "warn"]).optional().meta({
      description:
        "Block the commit or warn when the OSV service is temporarily unavailable.",
      default: "block",
    }),
  })
  .strict();

function policySchema<T extends z.ZodType>(objectSchema: T) {
  return z.union([checkSeveritySchema, objectSchema]);
}

export const simplePolicySchema = policySchema(simplePolicyObjectSchema);

export const deadCodePolicySchema = policySchema(
  simplePolicyObjectSchema.extend({
    entryPoints: z
      .array(
        z
          .string()
          .min(1)
          .max(1024)
          .regex(
            /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))(?!.*[\\:*?#[\]{}\u0000-\u001f\u007f-\u009f])[^/]+(?:\/[^/]+)*$/u,
            "Use an exact repository-relative source or HTML path without globs, URLs, or traversal.",
          ),
      )
      .max(256)
      .optional()
      .meta({
        description:
          "Additional exact repository-relative source or HTML entry paths; repository scope only, no globs.",
        default: [],
      }),
  }),
);

export const lintPolicySchema = policySchema(rulePolicyObjectSchema("lint"));

export const reactCorrectnessPolicySchema = policySchema(
  rulePolicyObjectSchema("reactCorrectness"),
);

export const reactAccessibilityPolicySchema = policySchema(
  rulePolicyObjectSchema("reactAccessibility"),
);

export const formattingPolicySchema = policySchema(
  formattingPolicyObjectSchema,
);

export const cyclomaticComplexityPolicySchema = policySchema(
  complexityPolicyObjectSchema(20),
);

export const readabilityComplexityPolicySchema = policySchema(
  complexityPolicyObjectSchema(15),
);

export const duplicationPolicySchema = policySchema(
  duplicationPolicyObjectSchema,
);
export const vulnerabilityPolicySchema = policySchema(
  vulnerabilityPolicyObjectSchema,
);

function describedPolicy<T extends z.ZodType>(schema: T, description: string) {
  return schema.optional().meta({ description });
}

export const checksSchema = z
  .object({
    formatting: describedPolicy(
      formattingPolicySchema,
      "Prettier formatting for changed JavaScript and TypeScript files.",
    ),
    lint: describedPolicy(
      lintPolicySchema,
      "ESLint correctness and maintainability findings in changed code.",
    ),
    types: describedPolicy(
      simplePolicySchema,
      "TypeScript type errors attributable to changed code.",
    ),
    cyclomaticComplexity: describedPolicy(
      cyclomaticComplexityPolicySchema,
      "Cyclomatic branch complexity; max defaults to 20 and can block worsening code.",
    ),
    readabilityComplexity: describedPolicy(
      readabilityComplexityPolicySchema,
      "Readability-oriented complexity; max defaults to 15 and can block worsening code.",
    ),
    structuralSecurity: describedPolicy(
      simplePolicySchema,
      "Semgrep-style structural security rules for changed code.",
    ),
    secrets: describedPolicy(
      simplePolicySchema,
      "Secretlint secret detection against the exact staged snapshot.",
    ),
    duplication: describedPolicy(
      duplicationPolicySchema,
      "Duplicated-code coverage; threshold is a percentage and defaults to 5.",
    ),
    dependencyArchitecture: describedPolicy(
      simplePolicySchema,
      "Dependency-cruiser architecture and import-boundary validation.",
    ),
    deadCode: describedPolicy(
      deadCodePolicySchema,
      "Unused files, exports, and dependencies reported by Knip.",
    ),
    reactCorrectness: describedPolicy(
      reactCorrectnessPolicySchema,
      "React and Hooks correctness validation for changed components.",
    ),
    reactAccessibility: describedPolicy(
      reactAccessibilityPolicySchema,
      "Static JSX accessibility checks for changed components.",
    ),
    vulnerabilities: describedPolicy(
      vulnerabilityPolicySchema,
      "Online OSV dependency vulnerability scanning with configurable outage handling.",
    ),
  })
  .strict();

// Availability behavior and duplication settings are repository/workspace-wide
// because neither can vary safely for an individual file target.
export const overrideChecksSchema = checksSchema.extend({
  deadCode: simplePolicySchema.optional(),
  duplication: simplePolicySchema.optional(),
  vulnerabilities: simplePolicySchema.optional(),
});

export type CheckPolicyInput =
  | z.infer<typeof deadCodePolicySchema>
  | z.infer<typeof simplePolicySchema>
  | z.infer<typeof lintPolicySchema>
  | z.infer<typeof reactCorrectnessPolicySchema>
  | z.infer<typeof reactAccessibilityPolicySchema>
  | z.infer<typeof formattingPolicySchema>
  | z.infer<typeof cyclomaticComplexityPolicySchema>
  | z.infer<typeof readabilityComplexityPolicySchema>
  | z.infer<typeof duplicationPolicySchema>
  | z.infer<typeof vulnerabilityPolicySchema>;
