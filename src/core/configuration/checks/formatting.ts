import { z } from "zod";

export const FORMATTING_ENGINES = ["managed", "project"] as const;

export type FormattingEngine = (typeof FORMATTING_ENGINES)[number];

export const formattingSettingsSchema = z
  .object({
    printWidth: z
      .number()
      .int()
      .positive()
      .meta({ description: "Maximum formatted line width." }),
    tabWidth: z
      .number()
      .int()
      .positive()
      .meta({ description: "Number of spaces per indentation level." }),
    useTabs: z
      .boolean()
      .meta({ description: "Indent lines with tabs instead of spaces." }),
    semi: z
      .boolean()
      .meta({ description: "Print semicolons at statement endings." }),
    singleQuote: z
      .boolean()
      .meta({ description: "Use single quotes instead of double quotes." }),
    quoteProps: z
      .enum(["as-needed", "consistent", "preserve"])
      .meta({ description: "How object property names are quoted." }),
    jsxSingleQuote: z
      .boolean()
      .meta({ description: "Use single quotes in JSX attributes." }),
    trailingComma: z
      .enum(["all", "es5", "none"])
      .meta({ description: "Print trailing commas where valid." }),
    bracketSpacing: z
      .boolean()
      .meta({ description: "Print spaces between object literal braces." }),
    bracketSameLine: z.boolean().meta({
      description: "Keep a multi-line element bracket on the last prop line.",
    }),
    arrowParens: z.enum(["always", "avoid"]).meta({
      description:
        "Include parentheses around a sole arrow function parameter.",
    }),
    proseWrap: z
      .enum(["always", "never", "preserve"])
      .meta({ description: "How Markdown prose is wrapped." }),
    endOfLine: z
      .enum(["lf", "crlf", "cr", "auto"])
      .meta({ description: "Line ending written by the formatter." }),
    singleAttributePerLine: z.boolean().meta({
      description: "Put each HTML, Vue, and JSX attribute on its own line.",
    }),
  })
  .strict();

export type FormattingSettings = z.infer<typeof formattingSettingsSchema>;

export const DEFAULT_FORMATTING_SETTINGS: Readonly<FormattingSettings> =
  Object.freeze({
    printWidth: 80,
    tabWidth: 2,
    useTabs: false,
    semi: true,
    singleQuote: false,
    quoteProps: "as-needed",
    jsxSingleQuote: false,
    trailingComma: "all",
    bracketSpacing: true,
    bracketSameLine: false,
    arrowParens: "always",
    proseWrap: "preserve",
    endOfLine: "lf",
    singleAttributePerLine: false,
  });

export function prettierOptions(
  settings: Readonly<FormattingSettings>,
): FormattingSettings {
  return {
    printWidth: settings.printWidth,
    tabWidth: settings.tabWidth,
    useTabs: settings.useTabs,
    semi: settings.semi,
    singleQuote: settings.singleQuote,
    quoteProps: settings.quoteProps,
    jsxSingleQuote: settings.jsxSingleQuote,
    trailingComma: settings.trailingComma,
    bracketSpacing: settings.bracketSpacing,
    bracketSameLine: settings.bracketSameLine,
    arrowParens: settings.arrowParens,
    proseWrap: settings.proseWrap,
    endOfLine: settings.endOfLine,
    singleAttributePerLine: settings.singleAttributePerLine,
  };
}
