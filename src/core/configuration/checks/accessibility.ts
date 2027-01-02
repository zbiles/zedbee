import { z } from "zod";
import { isUnsafeJsonKey } from "../strict-json.js";
import { immutableConfigurationSnapshot } from "../immutable-configuration.js";

const name = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\p{Cc}\p{Cf}\s]+$/u);
const key = name.refine(
  (value) => !isUnsafeJsonKey(value),
  "Unsafe mapping key",
);

/** Inert jsx-a11y settings only: no plugin, parser, or executable configuration. */
export const accessibilitySettingsSchema = z
  .object({
    components: z.record(key, name).optional().meta({
      description:
        "Map custom JSX components to their rendered DOM element names.",
    }),
    attributes: z.record(key, z.array(name)).optional().meta({
      description:
        "Map DOM attribute names to the JSX property names checked by jsx-a11y.",
    }),
    polymorphicPropName: name.optional().meta({
      description:
        "Property that supplies a component's rendered element, such as as.",
    }),
    polymorphicAllowList: z.array(name).optional().meta({
      description:
        "Components allowed to supply a polymorphic rendered element.",
    }),
  })
  .strict();

export type AccessibilitySettings = z.infer<typeof accessibilitySettingsSchema>;
export const DEFAULT_ACCESSIBILITY_SETTINGS: Readonly<AccessibilitySettings> =
  Object.freeze({});

export function validateAccessibilitySettings(
  input: unknown,
): Readonly<AccessibilitySettings> {
  return immutableConfigurationSnapshot(
    accessibilitySettingsSchema.parse(immutableConfigurationSnapshot(input)),
  );
}
