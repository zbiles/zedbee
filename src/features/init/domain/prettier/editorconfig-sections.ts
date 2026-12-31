import { posix } from "node:path";
import {
  editorConfigOptions,
  type EditorProperties,
  type EditorSection,
} from "./editorconfig-syntax.js";
import type { ImportedFormattingOverride } from "../../../../core/checks/contract/project-prettier.js";
import {
  DEFAULT_FORMATTING_SETTINGS,
  type FormattingSettings,
} from "../../../../core/configuration/checks/formatting.js";

const SETTING_FOR_PROPERTY: Record<string, keyof FormattingSettings> = {
  indent_size: "tabWidth",
  tab_width: "tabWidth",
  indent_style: "useTabs",
  max_line_length: "printWidth",
  end_of_line: "endOfLine",
  quote_type: "singleQuote",
};

function scopedPattern(directory: string, pattern: string): string {
  const relative = pattern.includes("/") ? pattern : `**/${pattern}`;
  return directory === "." ? relative : posix.join(directory, relative);
}

function simpleExtensions(pattern: string): ReadonlySet<string> | undefined {
  const match = /^\*\.([A-Za-z0-9_-]+|\{[A-Za-z0-9_,-]+\})$/u.exec(pattern);
  if (match?.[1] === undefined) return undefined;
  const body = match[1].replace(/^\{|\}$/gu, "");
  return new Set(body.split(","));
}

function scopedPatternsMayOverlap(left: string, right: string): boolean {
  const leftExtensions = simpleExtensions(left);
  const rightExtensions = simpleExtensions(right);
  if (leftExtensions === undefined || rightExtensions === undefined)
    return true;
  return [...leftExtensions].some((extension) =>
    rightExtensions.has(extension),
  );
}

function indentationDependsAcrossScopes(
  universal: EditorProperties,
  previous: EditorProperties,
  current: EditorProperties,
): boolean {
  const layered = {
    ...editorConfigOptions({ ...universal, ...previous }),
    ...editorConfigOptions({ ...universal, ...current }),
  };
  const combined = editorConfigOptions({
    ...universal,
    ...previous,
    ...current,
  });
  return (
    layered.tabWidth !== combined.tabWidth ||
    layered.useTabs !== combined.useTabs
  );
}

function changesIndentation(properties: EditorProperties): boolean {
  return ["indent_size", "indent_style", "tab_width"].some((key) =>
    Object.hasOwn(properties, key),
  );
}

/** Folds EditorConfig sections, outermost first, into managed settings. */
export class EditorConfigSections {
  readonly settings: Partial<FormattingSettings> = {};
  readonly overrides: ImportedFormattingOverride[] = [];
  readonly #universal: EditorProperties = {};
  readonly #scopedProperties = new Map<string, EditorProperties>();
  readonly #indentationPatterns = new Map<string, string>();
  #reportedIndentationOverlap = false;
  #scoped = false;

  constructor(
    private readonly projectRoot: string,
    private readonly limitations: string[],
    /** Settings the Prettier configuration decides, whatever is said here. */
    private readonly decided: Partial<FormattingSettings>,
  ) {}

  add(directory: string, section: EditorSection): void {
    const all = section.pattern === "*";
    const key = section.pattern.includes("/")
      ? `${directory}\0${section.pattern}`
      : section.pattern;
    const previous = this.#scopedProperties.get(key) ?? {};
    const converted = this.#convert(section, {
      ...this.#universal,
      ...previous,
      ...section.properties,
    });
    if (!all && changesIndentation(section.properties)) {
      this.#reportIndentationOverlap(key, section);
      this.#indentationPatterns.set(key, section.pattern);
    }
    this.#reportUnlimitedWidth(converted);
    this.#restoreUnsetDefaults(section, converted);
    if (Object.keys(converted).length === 0) return;
    if (all) this.#applyUniversal(section);
    if (all && !this.#scoped) {
      Object.assign(this.settings, converted);
      return;
    }
    this.#scoped = true;
    if (!all)
      this.#scopedProperties.set(key, { ...previous, ...section.properties });
    const files = all
      ? this.projectRoot === "."
        ? "**/*"
        : `${this.projectRoot}/**`
      : this.#projectPattern(directory, section.pattern);
    if (files === undefined) return;
    this.overrides.push(
      Object.freeze({
        files: Object.freeze([files]),
        excludeFiles: Object.freeze([]),
        settings: Object.freeze(converted),
      }),
    );
  }

  /** Only settings this section itself changes; layers already carry the rest. */
  #convert(
    section: EditorSection,
    layered: EditorProperties,
  ): Partial<FormattingSettings> {
    const converted = editorConfigOptions(layered);
    const changed = new Set(Object.keys(section.properties));
    if (!changesIndentation(section.properties)) {
      delete converted.tabWidth;
      delete converted.useTabs;
    }
    if (!changed.has("max_line_length")) delete converted.printWidth;
    if (!changed.has("end_of_line")) delete converted.endOfLine;
    if (!changed.has("quote_type")) delete converted.singleQuote;
    return converted;
  }

  #reportIndentationOverlap(key: string, section: EditorSection): void {
    if (this.#reportedIndentationOverlap) return;
    if ("tabWidth" in this.decided && "useTabs" in this.decided) return;
    const overlaps = [...this.#scopedProperties].some(
      ([other, previous]) =>
        other !== key &&
        scopedPatternsMayOverlap(
          this.#indentationPatterns.get(other) ?? "",
          section.pattern,
        ) &&
        indentationDependsAcrossScopes(
          this.#universal,
          previous,
          section.properties,
        ),
    );
    if (!overlaps) return;
    this.limitations.push(
      "Potentially overlapping scoped sections use dependent EditorConfig indentation properties; copy mode cannot preserve every overlap exactly.",
    );
    this.#reportedIndentationOverlap = true;
  }

  #reportUnlimitedWidth(converted: Partial<FormattingSettings>): void {
    if (Number.isFinite(converted.printWidth ?? 80)) return;
    if (!("printWidth" in this.decided))
      this.limitations.push(
        "EditorConfig max_line_length=off cannot be copied as a finite managed printWidth.",
      );
    delete converted.printWidth;
  }

  /** An unset must clear a previously imported value, not inherit it. */
  #restoreUnsetDefaults(
    section: EditorSection,
    converted: Partial<FormattingSettings>,
  ): void {
    for (const [key, value] of Object.entries(section.properties)) {
      const setting = SETTING_FOR_PROPERTY[key];
      if (value === "unset" && setting)
        Object.assign(converted, {
          [setting]: DEFAULT_FORMATTING_SETTINGS[setting],
        });
    }
  }

  #applyUniversal(section: EditorSection): void {
    for (const properties of this.#scopedProperties.values())
      for (const key of Object.keys(section.properties)) delete properties[key];
    Object.assign(this.#universal, section.properties);
  }

  /** The section's pattern inside the project, when it can be exact. */
  #projectPattern(directory: string, pattern: string): string | undefined {
    const original = scopedPattern(directory, pattern.replace(/^\//u, ""));
    if (this.projectRoot === "." || original.startsWith(`${this.projectRoot}/`))
      return original;
    // Basename patterns have an exact scope-relative representation.
    if (!pattern.includes("/")) return `${this.projectRoot}/**/${pattern}`;
    this.limitations.push(
      `EditorConfig pattern ${pattern} from ${directory} cannot be copied into ${this.projectRoot} exactly.`,
    );
    return undefined;
  }
}
