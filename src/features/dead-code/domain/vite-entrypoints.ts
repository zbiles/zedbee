import { leavesFolder } from "../../../shared/repository-path.js";
import { SOURCE_PATH } from "../../../core/project/source-paths.js";
import { posix } from "node:path";
import { ContainedFileSizeError } from "../../../core/files/open-contained-file.js";
import { readContainedFile } from "../../../core/files/read-contained-file.js";
import type { SnapshotRegistry } from "../../../core/files/snapshot-registry.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../../core/project/types.js";
import { owningWorkspace } from "../../../core/project/workspace-owner.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { unsupportedEntrypoint } from "./entrypoint-error.js";
import { htmlModuleSources } from "./html-module-scripts.js";
import { moduleSourcePath } from "./module-url.js";
import { viteConfigIsCustom } from "./vite-config-shape.js";
import {
  canonicalRepositoryPath,
  declaresVite,
  VITE_CONFIGS,
  workspacePrefix,
} from "../../../core/checks/project/vite-inputs.js";

const HTML = /\.html$/iu;

interface ViteEntrypointOptions {
  readonly inspection: RepositoryInspection;
  readonly workspace: WorkspaceInspection;
  readonly registry: SnapshotRegistry;
  /** Repository-relative entry points named in the configuration. */
  readonly explicit?: readonly string[] | undefined;
  /** Told about every path whose presence or content affects the result. */
  readonly capture?: ((path: string) => void) | undefined;
  readonly allowMissingExplicit?: boolean | undefined;
}

async function readHtml(
  registry: SnapshotRegistry,
  html: string,
): Promise<string> {
  try {
    return await readContainedFile(registry, html, {
      maxBytes: LIMITS.deadCode.htmlBytes,
    });
  } catch (error) {
    if (error instanceof ContainedFileSizeError)
      unsupportedEntrypoint(html, "HTML exceeds the 256 KiB parser budget");
    throw error;
  }
}

/** Collects the entry sources of one workspace. */
class ViteEntrypoints {
  readonly entries = new Set<string>();
  readonly #options: ViteEntrypointOptions;
  readonly #prefix: string;
  /** Explicit entries this workspace owns. */
  readonly #selected: readonly string[];
  /** Explicit sources stand in for whatever the HTML does not say. */
  readonly #explicitSources: boolean;

  constructor(options: ViteEntrypointOptions) {
    this.#options = options;
    this.#prefix = workspacePrefix(options.workspace);
    this.#selected = this.#selectExplicit(options.explicit ?? []);
    this.#explicitSources = this.#selected.some((path) =>
      SOURCE_PATH.test(path),
    );
  }

  /** Roots every entry; returns how many module scripts were among them. */
  async collect(isVite: boolean): Promise<number> {
    const htmlPaths = new Set(this.#selected.filter((path) => HTML.test(path)));
    if (isVite) {
      const customConfiguration = await this.#addConfig();
      const path = `${this.#prefix}index.html`;
      this.#options.capture?.(path);
      if (!customConfiguration && this.#isFile(path)) htmlPaths.add(path);
    }
    for (const path of this.#selected)
      if (!htmlPaths.has(path)) this.#addSource(path, path);
    let moduleEntries = 0;
    for (const html of htmlPaths) moduleEntries += await this.#addHtml(html);
    return moduleEntries;
  }

  #selectExplicit(explicit: readonly string[]): readonly string[] {
    const { registry, capture, allowMissingExplicit } = this.#options;
    return explicit
      .filter((path) => this.#ownsLexically(path))
      .filter((path) => {
        capture?.(path);
        return !(
          allowMissingExplicit === true &&
          registry.resolve(path) === undefined &&
          !registry.unavailableSymlinks?.has(path)
        );
      });
  }

  #isFile(path: string): boolean {
    return this.#options.registry.resolve(path)?.targetKind === "file";
  }

  #ownsLexically(path: string): boolean {
    const { inspection, workspace } = this.#options;
    return (
      owningWorkspace(inspection.workspaces, path)?.relativeRoot ===
      workspace.relativeRoot
    );
  }

  /** A file owned both by its own path and by the path it resolves to. */
  #owns(path: string): boolean {
    const { registry } = this.#options;
    const resolved = registry.resolve(path);
    return (
      resolved?.targetKind === "file" &&
      this.#ownsLexically(path) &&
      this.#ownsLexically(
        canonicalRepositoryPath(registry, resolved.canonicalPath),
      )
    );
  }

  #addSource(path: string, origin: string): void {
    const { registry, workspace, capture } = this.#options;
    if (
      leavesFolder(path) ||
      posix.isAbsolute(path) ||
      !this.#ownsLexically(path)
    )
      unsupportedEntrypoint(origin, "entry URL escapes its owning workspace");
    capture?.(path);
    if (
      !SOURCE_PATH.test(path) ||
      /\.d\.[cm]?ts$/iu.test(path) ||
      !this.#owns(path)
    )
      unsupportedEntrypoint(
        origin,
        "entry source is missing, unsupported, or owned by another workspace",
      );
    // The lexical alias itself may not appear in sourceFiles; Knip can resolve a
    // contained alias, but never root an undiscovered canonical source.
    const canonical = canonicalRepositoryPath(
      registry,
      registry.resolve(path)!.canonicalPath,
    );
    if (
      !workspace.sourceFiles.includes(canonical) &&
      !workspace.sourceFiles.includes(path)
    )
      unsupportedEntrypoint(
        origin,
        "entry source was excluded from project discovery",
      );
    this.entries.add(path.slice(this.#prefix.length));
    // Knip inventories lexical aliases and their canonical file separately.
    // Keep both identities rooted for a contained HTML entry.
    this.entries.add(canonical.slice(this.#prefix.length));
  }

  /** Roots the first present Vite config; true when it is custom or opaque. */
  async #addConfig(): Promise<boolean> {
    const { registry, capture } = this.#options;
    let custom: boolean | undefined;
    for (const config of VITE_CONFIGS) {
      const path = `${this.#prefix}${config}`;
      capture?.(path);
      if (custom !== undefined || !this.#isFile(path)) continue;
      this.#addSource(path, path);
      custom = await viteConfigIsCustom(registry, path);
      if (custom && !this.#selected.some((entry) => !HTML.test(entry)))
        unsupportedEntrypoint(
          path,
          "custom or opaque Vite configuration requires explicit source entries",
        );
    }
    return custom === true;
  }

  /** Roots each module script of one HTML entry; returns how many it rooted. */
  async #addHtml(html: string): Promise<number> {
    const { registry, workspace, capture } = this.#options;
    capture?.(html);
    if (!this.#owns(html))
      unsupportedEntrypoint(
        html,
        "HTML entry is missing or owned by another workspace",
      );
    const text = await readHtml(registry, html);
    let count = 0;
    for (const src of await htmlModuleSources(
      text,
      html,
      this.#explicitSources,
    )) {
      const path = moduleSourcePath(
        html,
        src,
        workspace,
        this.#explicitSources,
      );
      if (path === undefined) continue;
      this.#addSource(path, html);
      count++;
    }
    return count;
  }
}

export async function resolveViteEntrypoints(
  options: ViteEntrypointOptions,
): Promise<{
  entry: readonly string[];
  ignoreDependencies: readonly string[];
}> {
  const entrypoints = new ViteEntrypoints(options);
  const isVite = declaresVite(options.workspace);
  const moduleEntries = await entrypoints.collect(isVite);
  return {
    entry: [...entrypoints.entries].sort(compareCodeUnits),
    ignoreDependencies: isVite && moduleEntries > 0 ? ["vite"] : [],
  };
}
