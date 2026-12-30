import { realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isContainedPath } from "../../../shared/repository-path.js";
import { representableConfig } from "./native-config-settings.js";
import type {
  ImportableNativeConfig,
  ProjectPrettierRequest,
} from "../../../core/checks/contract/project-prettier.js";
import { WorkerConfigError, type WorkerProject } from "./worker-project.js";

type ImportConfigRequest = Extract<
  ProjectPrettierRequest,
  { operation: "importConfig" }
>;

type SharedConfigRequest = Extract<
  ImportConfigRequest,
  { configPackage: string }
>;

async function defaultExport(path: string): Promise<unknown> {
  const module = (await import(pathToFileURL(path).href)) as {
    default?: unknown;
  };
  return module.default;
}

function outsideWorkspace(): WorkerConfigError {
  return new WorkerConfigError(
    "PROJECT_PRETTIER_CONFIG_INVALID",
    "The shared configuration is outside the formatting workspace.",
  );
}

/**
 * A package-exported shared configuration resolves through the project's
 * approved installed dependencies inside the mirror, then executes once
 * under this consented evaluation.
 */
async function loadSharedConfig(
  { treeRoot, projectRoot, capturedImportSources }: WorkerProject,
  { configPackage, originConfig }: SharedConfigRequest,
): Promise<unknown> {
  const require = createRequire(
    originConfig === undefined
      ? join(treeRoot, projectRoot, "package.json")
      : resolve(treeRoot, originConfig),
  );
  if (
    configPackage.startsWith(".") &&
    !isContainedPath(
      treeRoot,
      resolve(dirname(resolve(treeRoot, originConfig!)), configPackage),
    )
  )
    throw outsideWorkspace();
  const resolved = require.resolve(configPackage);
  if (
    (capturedImportSources || originConfig !== undefined) &&
    !isContainedPath(treeRoot, await realpath(resolved))
  )
    throw outsideWorkspace();
  return extname(resolved) === ".json"
    ? (require(resolved) as unknown)
    : defaultExport(resolved);
}

export async function importConfig(
  project: WorkerProject,
  request: ImportConfigRequest,
): Promise<ImportableNativeConfig> {
  if ("configPackage" in request)
    return representableConfig(await loadSharedConfig(project, request));
  const absolute = resolve(project.treeRoot, request.configFile);
  if (!isContainedPath(project.treeRoot, absolute)) {
    throw new Error("Configuration is outside the formatting workspace");
  }
  return representableConfig(await defaultExport(absolute));
}
