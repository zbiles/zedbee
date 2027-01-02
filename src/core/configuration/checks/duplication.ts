import { z } from "zod";

export const duplicationSettingsSchema = z
  .object({
    minLines: z.number().int().positive().meta({
      description: "Minimum duplicate fragment length in source lines.",
    }),
    minTokens: z.number().int().positive().meta({
      description: "Minimum duplicate fragment length in parsed tokens.",
    }),
    mode: z
      .enum(["strict", "mild", "weak"])
      .meta({ description: "jscpd matching strictness." }),
  })
  .strict();

export type DuplicationSettings = z.infer<typeof duplicationSettingsSchema>;

export const DEFAULT_DUPLICATION_SETTINGS: Readonly<DuplicationSettings> =
  Object.freeze({
    minLines: 5,
    minTokens: 50,
    mode: "mild",
  });

export function jscpdOptions(
  settings: Readonly<DuplicationSettings>,
): DuplicationSettings {
  return {
    minLines: settings.minLines,
    minTokens: settings.minTokens,
    mode: settings.mode,
  };
}
