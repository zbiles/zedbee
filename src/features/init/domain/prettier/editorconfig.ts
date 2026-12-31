import { posix } from "node:path";
import { parseEditorConfig } from "./editorconfig-syntax.js";
import type { ImportedFormattingOverride } from "../../../../core/checks/contract/project-prettier.js";
import type { FormattingSettings } from "../../../../core/configuration/checks/formatting.js";
import { readContainedFile } from "../../../../core/files/read-contained-file.js";
import type { SnapshotRegistry } from "../../../../core/files/snapshot-registry.js";
import { LIMITS } from "../../../../shared/settings/limits.js";
import { EditorConfigSections } from "./editorconfig-sections.js";

type ParsedEditorConfig = ReturnType<typeof parseEditorConfig>;

function parentDirectory(directory: string): string | undefined {
  if (directory === ".") return undefined;
  const parent = posix.dirname(directory);
  return parent === "" ? "." : parent;
}

interface EditorConfigImport {
  readonly settings: Partial<FormattingSettings>;
  readonly overrides: readonly ImportedFormattingOverride[];
  readonly limitations: readonly string[];
}

/** The EditorConfig files that apply to a project, innermost first. */
async function applicableEditorConfigs(
  registry: SnapshotRegistry,
  projectRoot: string,
  limitations: string[],
): Promise<{ directory: string; config: ParsedEditorConfig }[]> {
  const parsed: { directory: string; config: ParsedEditorConfig }[] = [];
  let current: string | undefined = projectRoot === "" ? "." : projectRoot;
  while (current !== undefined) {
    const path =
      current === "." ? ".editorconfig" : posix.join(current, ".editorconfig");
    if (registry.resolve(path)?.targetKind === "file") {
      try {
        const contents = await readContainedFile(registry, path, {
          maxBytes: LIMITS.files.editorConfigBytes,
        });
        const config = parseEditorConfig(contents);
        parsed.push({ directory: current, config });
        if (config.root) break;
      } catch {
        limitations.push(
          `${path} could not be read; its EditorConfig values were not copied.`,
        );
      }
    }
    current = parentDirectory(current);
  }
  return parsed;
}

/** Reads applicable EditorConfig files as data and preserves scoped sections. */
export async function editorConfigImport(
  registry: SnapshotRegistry,
  projectRoot: string,
  decided: Partial<FormattingSettings> = {},
): Promise<EditorConfigImport> {
  const limitations: string[] = [];
  const parsed = await applicableEditorConfigs(
    registry,
    projectRoot,
    limitations,
  );
  const sections = new EditorConfigSections(projectRoot, limitations, decided);
  for (const { directory, config } of parsed.reverse())
    for (const section of config.sections) sections.add(directory, section);
  return Object.freeze({
    settings: Object.freeze(sections.settings),
    overrides: Object.freeze(sections.overrides),
    limitations: Object.freeze(limitations),
  });
}
