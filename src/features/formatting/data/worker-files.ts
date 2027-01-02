import { defined } from "#src/shared/defined.js";
import { relativeRepositoryPath } from "#src/shared/repository-path.js";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { LIMITS } from "#src/shared/settings/limits.js";
import { isContainedPath } from "#src/shared/repository-path.js";
import type {
  ProjectFormatResult,
  ProjectFormatSupport,
} from "#src/core/checks/contract/project-prettier.js";
import {
  WorkerConfigError,
  type PrettierModule,
  type WorkerProject,
} from "./worker-project.js";

interface IgnoreFile {
  readonly path: string;
  readonly reason: "prettierignore" | "gitignore";
}

interface SupportedFile {
  readonly kind: "supported";
  readonly options: import("prettier").Options;
  readonly configFile?: string;
}

type ClassifiedFile =
  SupportedFile | Exclude<ProjectFormatSupport, { kind: "supported" }>;

async function resolveOptions(
  file: string,
  prettier: PrettierModule,
  treeRoot: string,
): Promise<{
  readonly options: import("prettier").Options;
  readonly configFile?: string;
}> {
  const configPath = await prettier.resolveConfigFile(file);
  if (configPath === null) {
    // Keep native EditorConfig matching (including numeric ranges). The
    // owned workspace parent has root=true, bounding its ancestor search;
    // this explicit empty config is never reported as repository provenance.
    return {
      options:
        (await prettier.resolveConfig(file, {
          config: join(dirname(treeRoot), "empty-prettier-config.json"),
          editorconfig: true,
        })) ?? {},
    };
  }
  if (!isContainedPath(treeRoot, configPath)) {
    // A resolved path outside the mirror must never be executed; reporting
    // defaults as if the project chose them would be a silent fallback.
    throw new WorkerConfigError(
      "PROJECT_PRETTIER_CONFIG_INVALID",
      "The resolved Prettier configuration is outside the selected snapshot.",
    );
  }
  return {
    options:
      (await prettier.resolveConfig(file, {
        config: configPath,
        editorconfig: true,
      })) ?? {},
    configFile: relativeRepositoryPath(treeRoot, configPath),
  };
}

/** Classifies and formats files with the project's own Prettier. */
export class WorkerFiles {
  private ignoreFiles: readonly IgnoreFile[] | undefined;
  private readonly classifications = new Map<string, SupportedFile>();

  constructor(private readonly project: WorkerProject) {}

  async classify(file: string): Promise<ProjectFormatSupport> {
    const classified = await this.classifyFile(file);
    if (classified.kind === "ignored") return classified;
    this.rememberClassification(file, classified);
    return {
      kind: "supported",
      ...defined({ configFile: classified.configFile }),
    };
  }

  async format(file: string, source: string): Promise<ProjectFormatResult> {
    const { prettier, treeRoot } = this.project;
    const cached = this.classifications.get(file);
    this.classifications.delete(file);
    const classified = cached ?? (await this.classifyFile(file));
    if (classified.kind === "ignored") return classified;
    const text = await prettier.format(source, {
      ...classified.options,
      filepath: resolve(treeRoot, file),
    });
    return { kind: "formatted", text };
  }

  private rememberClassification(file: string, result: SupportedFile): void {
    if (
      this.classifications.size >= LIMITS.projectPrettier.classificationEntries
    ) {
      const oldest = this.classifications.keys().next().value;
      if (oldest !== undefined) this.classifications.delete(oldest);
    }
    this.classifications.set(file, result);
  }

  private async classifyFile(file: string): Promise<ClassifiedFile> {
    const { prettier, treeRoot } = this.project;
    const absolute = resolve(treeRoot, file);
    if (!isContainedPath(treeRoot, absolute)) {
      return { kind: "ignored", reason: "unsupported" };
    }
    for (const { path, reason } of this.projectIgnoreFiles())
      if (await this.isIgnoredBy(absolute, path))
        return { kind: "ignored", reason };
    const { options, configFile } = await resolveOptions(
      absolute,
      prettier,
      treeRoot,
    );
    // Parser inference must see the project's own plugins; otherwise a file
    // supported only through a plugin would be reported as unsupported.
    const supported = await prettier.getFileInfo(absolute, {
      withNodeModules: false,
      resolveConfig: false,
      plugins: (options.plugins as string[] | undefined) ?? [],
    });
    if (
      supported.inferredParser === null &&
      typeof options.parser !== "string"
    ) {
      return { kind: "ignored", reason: "unsupported" };
    }
    return {
      kind: "supported",
      options,
      ...defined({ configFile }),
    };
  }

  /**
   * The ignore files of the repository and of the project, whichever folder
   * Prettier is usually run from. Checked once per worker session.
   */
  private projectIgnoreFiles(): readonly IgnoreFile[] {
    if (this.ignoreFiles !== undefined) return this.ignoreFiles;
    const { treeRoot, projectRoot } = this.project;
    const folders = new Set([treeRoot, resolve(treeRoot, projectRoot)]);
    this.ignoreFiles = [...folders]
      .flatMap((folder): IgnoreFile[] => [
        { path: join(folder, ".prettierignore"), reason: "prettierignore" },
        { path: join(folder, ".gitignore"), reason: "gitignore" },
      ])
      .filter(({ path }) => existsSync(path));
    return this.ignoreFiles;
  }

  private async isIgnoredBy(
    file: string,
    ignorePath: string,
  ): Promise<boolean> {
    const info = await this.project.prettier.getFileInfo(file, {
      ignorePath,
      withNodeModules: false,
      resolveConfig: false,
    });
    return info.ignored;
  }
}
