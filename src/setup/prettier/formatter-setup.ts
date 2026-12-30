import { readProjectPrettierTrust } from "../../checks/prettier/project-trust.js";
import type {
  InitFormattingDetection,
  InitFormattingImport,
} from "../types.js";
import { discoverProjectPrettier } from "./discovery.js";
import type { ExecutableConfigTarget } from "./executable-imports.js";
import { previewPrettierSettingsImport } from "./import.js";

export interface FormattingSetup {
  readonly imported: InitFormattingImport;
  readonly detection: readonly InitFormattingDetection[];
  /** Primary project used for messages and executable-config evaluation. */
  readonly projectRoot: string;
  /** Every discovered project root; project mode enables each of them. */
  readonly projectRoots: readonly string[];
  /** Roots that already hold a local executable-code grant. */
  readonly storedTrustRoots: readonly string[];
  readonly executableTargets: readonly ExecutableConfigTarget[];
}

export async function resolveFormattingSetup(
  repositoryRoot: string,
): Promise<FormattingSetup> {
  // Discovery failures are reported; they are never converted into an empty
  // setup that would misrepresent the project.
  const discoveries = await discoverProjectPrettier(repositoryRoot);
  const projectRoots = discoveries.map((entry) => entry.projectRoot);
  const storedTrust = await Promise.all(
    projectRoots.map((root) =>
      readProjectPrettierTrust(repositoryRoot, root).catch(() => undefined),
    ),
  );
  const storedTrustRoots = projectRoots.filter(
    (_root, index) => storedTrust[index] === "v1",
  );
  const projectRoot =
    discoveries.find((entry) => entry.projectRoot === ".")?.projectRoot ??
    discoveries[0]?.projectRoot ??
    ".";
  const preview = await previewPrettierSettingsImport(
    repositoryRoot,
    new Map(),
    discoveries,
  );
  const sharedConfigs = new Map(
    preview.sharedConfigs.map(
      (entry) => [entry.projectRoot, entry.specifier] as const,
    ),
  );
  const detection = Object.freeze(
    discoveries.map((entry) => {
      const sharedConfig = sharedConfigs.get(entry.projectRoot);
      return Object.freeze({
        projectRoot: entry.projectRoot,
        ...(entry.version === undefined ? {} : { version: entry.version }),
        status: entry.status,
        executableConfig: entry.executableConfig,
        configPaths: Object.freeze([...entry.configPaths]),
        ...(sharedConfig === undefined ? {} : { sharedConfig }),
      });
    }),
  );
  const limitations = [...preview.limitations];
  const executableTargets: ExecutableConfigTarget[] = [
    ...preview.executableConfigs.map(({ projectRoot, configPath }) => ({
      projectRoot,
      target: { configPath },
    })),
  ];
  for (const { projectRoot, configPath, specifier } of preview.sharedConfigs)
    executableTargets.push({
      projectRoot,
      target: { sharedConfig: specifier, configPath },
    });
  return Object.freeze({
    imported: Object.freeze({
      settings: preview.settings,
      overrides: preview.overrides,
      ...(preview.pathExclusions === undefined
        ? {}
        : { pathExclusions: preview.pathExclusions }),
      limitations: Object.freeze(limitations),
    }),
    detection,
    projectRoot,
    projectRoots: Object.freeze(projectRoots),
    storedTrustRoots: Object.freeze(storedTrustRoots),
    executableTargets: Object.freeze(executableTargets),
  });
}

export class ProjectPrettierTrustRequiredError extends Error {
  readonly projectRoot: string;
  constructor(projectRoot: string) {
    super(
      `Using the project's Prettier in ${
        projectRoot === "." ? "the repository root" : projectRoot
      } requires explicit trust. Re-run with --trust-project-prettier or interactively.`,
    );
    this.name = "ProjectPrettierTrustRequiredError";
    this.projectRoot = projectRoot;
  }
}
