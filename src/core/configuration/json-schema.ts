import { CONFIGURABLE_RULE_CHECK_IDS } from "./settings-registry.js";
import { format } from "prettier";
import { z } from "zod";
import {
  managedRuleInventory,
  type RuleCheckId,
} from "./checks/eslint-rules.js";
import { configFileSchema } from "./schema.js";

type ConfigJsonSchema = Record<string, unknown>;

const RULE_CONFIGURATION_DEFINITION = "managedEslintRuleConfiguration";

function ruleSeverityJsonSchema(): ConfigJsonSchema {
  return {
    anyOf: [
      {
        type: "string",
        enum: ["off", "warn", "error"],
        description:
          "Whether a rule is disabled, reports a warning, or reports an error.",
      },
      {
        type: "number",
        enum: [0, 1, 2],
      },
    ],
  };
}

function ruleConfigurationJsonSchema(): ConfigJsonSchema {
  return {
    anyOf: [
      ruleSeverityJsonSchema(),
      {
        type: "array",
        minItems: 1,
        items: [ruleSeverityJsonSchema()],
        additionalItems: true,
      },
    ],
    description:
      'ESLint rule severity ("off", "warn", "error", 0, 1, 2) or [severity, ...options].',
  };
}

function ruleConfigurationJsonSchemaReference(): ConfigJsonSchema {
  return { $ref: `#/definitions/${RULE_CONFIGURATION_DEFINITION}` };
}

function boundedRuleSettingsJsonSchema(checkId: RuleCheckId): ConfigJsonSchema {
  return {
    type: "object",
    properties: Object.fromEntries(
      [...managedRuleInventory(checkId).keys()]
        .sort()
        .map((ruleId) => [ruleId, ruleConfigurationJsonSchemaReference()]),
    ),
    additionalProperties: false,
    description:
      "Managed rule overrides for known core, TypeScript ESLint, React, Hooks, or JSX accessibility rule IDs.",
  };
}

function patchRuleSettingsSchema(
  checksProperties: Record<string, Record<string, unknown>> | undefined,
): void {
  if (checksProperties === undefined) return;

  for (const checkId of CONFIGURABLE_RULE_CHECK_IDS) {
    const policySchema = checksProperties[checkId] as
      { anyOf?: unknown[] } | undefined;
    const objectSchema = policySchema?.anyOf?.find(
      (candidate): candidate is { properties?: Record<string, unknown> } =>
        typeof candidate === "object" &&
        candidate !== null &&
        "properties" in candidate,
    );
    if (objectSchema?.properties?.rules !== undefined) {
      objectSchema.properties.rules = boundedRuleSettingsJsonSchema(checkId);
    }
  }
}

export function generateConfigJsonSchema(): ConfigJsonSchema {
  const generated = z.toJSONSchema(configFileSchema, {
    target: "draft-07",
    io: "input",
  });
  const schema = JSON.parse(JSON.stringify(generated)) as ConfigJsonSchema;
  schema.definitions = {
    ...((schema.definitions as Record<string, unknown> | undefined) ?? {}),
    [RULE_CONFIGURATION_DEFINITION]: ruleConfigurationJsonSchema(),
  };
  const properties = schema.properties as
    Record<string, Record<string, unknown>> | undefined;

  // Zod currently omits empty metadata defaults on nested input schemas.
  // Restore the runtime defaults explicitly for editor completion.
  if (properties?.checks !== undefined) {
    properties.checks.default = {};
  }
  if (properties?.overrides !== undefined) {
    properties.overrides.default = [];
  }
  if (properties?.exclusions !== undefined) {
    properties.exclusions.default = [];
  }
  patchRuleSettingsSchema(
    (
      properties?.checks as
        { properties?: Record<string, Record<string, unknown>> } | undefined
    )?.properties,
  );
  patchRuleSettingsSchema(
    (
      (
        properties?.overrides as
          { items?: { properties?: Record<string, unknown> } } | undefined
      )?.items?.properties?.checks as
        { properties?: Record<string, Record<string, unknown>> } | undefined
    )?.properties,
  );

  return schema;
}

export async function serializeConfigJsonSchema(): Promise<string> {
  return format(JSON.stringify(generateConfigJsonSchema(), null, 2), {
    parser: "json",
    endOfLine: "lf",
  });
}
