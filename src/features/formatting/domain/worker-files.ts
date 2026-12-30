import { defined } from "../../../shared/defined.js";
import { relativeRepositoryPath } from "../../../shared/repository-path.js";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { LIMITS } from "../../../shared/settings/limits.js";
import { isContainedPath } from "../../../shared/repository-path.js";
import type {
  ProjectFormatResult,
  ProjectFormatSupport,
} from "../../../core/checks/contract/project-prettier.js";
import {
  WorkerConfigError,
  type PrettierModule,
  type WorkerProject,
} from "./worker-project.js";

interface ProjectIgnoreFiles {
  readonly prettierIgnore?: string;
  readonly gitIgnore?: string;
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
  private ignoreFiles: ProjectIgnoreFiles | undefined;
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
    const { prettierIgnore, gitIgnore } = this.projectIgnoreFiles();
    const ignorePaths = [prettierIgnore, gitIgnore].filter(
      (path) => path !== undefined,
    );
    if (await this.isIgnoredBy(absolute, ignorePaths)) {
      return { kind: "ignored", reason: await this.ignoreReason(absolute) };
    }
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
   * Explicit project-root ignore files only, checked once per worker session;
   * other projects' files are not read.
   */
  private projectIgnoreFiles(): ProjectIgnoreFiles {
    if (this.ignoreFiles !== undefined) return this.ignoreFiles;
    const directory = resolve(this.project.treeRoot, this.project.projectRoot);
    const prettierIgnore = join(directory, ".prettierignore");
    const gitIgnore = join(directory, ".gitignore");
    this.ignoreFiles = {
      ...(existsSync(prettierIgnore) ? { prettierIgnore } : {}),
      ...(existsSync(gitIgnore) ? { gitIgnore } : {}),
    };
    return this.ignoreFiles;
  }

  private async isIgnoredBy(
    file: string,
    ignorePaths: readonly string[],
  ): Promise<boolean> {
    if (ignorePaths.length === 0) return false;
    const info = await this.project.prettier.getFileInfo(file, {
      ignorePath: [...ignorePaths],
      withNodeModules: false,
      resolveConfig: false,
    });
    return info.ignored === true;
  }

  private async ignoreReason(
    file: string,
  ): Promise<"prettierignore" | "gitignore"> {
    const { prettierIgnore, gitIgnore } = this.projectIgnoreFiles();
    if (
      prettierIgnore !== undefined &&
      (await this.isIgnoredBy(file, [prettierIgnore]))
    ) {
      return "prettierignore";
    }
    if (
      gitIgnore !== undefined &&
      (await this.isIgnoredBy(file, [gitIgnore]))
    ) {
      return "gitignore";
    }
    return "prettierignore";
  }
}
