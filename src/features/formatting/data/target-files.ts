import { relativeRepositoryPath } from "../../../shared/repository-path.js";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { compareCodeUnits } from "../../../shared/compare.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import {
  isGeneratedLockfile,
  isSupportedPrettierPath,
} from "../../../core/checks/applicability/formatting-paths.js";
import type { prettierOptions } from "../../../core/configuration/checks/formatting.js";
import type { CheckResult } from "../../../core/findings/types.js";
import {
  capturedSourcePaths,
  capturedSourceInput,
} from "../../../core/project/source-capture.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { incompleteResult } from "../../../core/checks/results/incomplete-result.js";
import { collectProjectFormattingInventory } from "./project-inventory.js";

function relevantFiles(context: CheckRunContext): string[] {
  return [...context.changeSet.files.values()]
    .filter(
      (file) => file.status !== "deleted" && isSupportedPrettierPath(file.path),
    )
    .map((file) => file.path)
    .sort(compareCodeUnits);
}

async function allSupportedFiles(
  root: string,
  directory = root,
): Promise<string[]> {
  const files: string[] = [];
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries.sort((left, right) =>
    compareCodeUnits(left.name, right.name),
  )) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await allSupportedFiles(root, fullPath)));
    } else if (entry.isFile()) {
      const repositoryPath = relativeRepositoryPath(root, fullPath);
      if (isSupportedPrettierPath(repositoryPath)) {
        files.push(repositoryPath);
      }
    }
  }
  return files;
}

export interface ManagedFile {
  readonly file: string;
  readonly settings: Parameters<typeof prettierOptions>[0];
}

async function projectInventoryFiles(
  context: CheckRunContext,
): Promise<string[] | CheckResult> {
  // The project engine decides support itself; the inventory is a
  // bounded regular-file view independent of the managed allowlist.
  const inventory = await collectProjectFormattingInventory(
    context.snapshots.targetDir,
  );
  const combined = new Set(inventory.files);
  let inventoryTruncated = inventory.truncated;
  const capturedPaths = [
    ...capturedSourcePaths(context.snapshots.targetDir),
  ].sort(compareCodeUnits);
  for (const file of capturedPaths) {
    const captured = capturedSourceInput(context.snapshots.targetDir, file);
    if (
      combined.has(file) ||
      isGeneratedLockfile(file) ||
      captured?.entry?.kind !== "file"
    ) {
      continue;
    }
    if (combined.size === LIMITS.projectPrettier.inventoryFiles) {
      inventoryTruncated = true;
      break;
    }
    combined.add(file);
  }
  if (inventoryTruncated) {
    return incompleteResult({
      checkId: "formatting",
      durationMs: 0,
      code: "PROJECT_PRETTIER_INVENTORY_LIMIT",
      message:
        "Project formatting found more files than it can safely inventory.",
      remediation:
        "Narrow formatting with path overrides or run formatting on a smaller project.",
    });
  }
  return [...combined].sort(compareCodeUnits);
}

async function managedInventoryFiles(
  context: CheckRunContext,
): Promise<string[]> {
  const files = await allSupportedFiles(context.snapshots.targetDir);
  // The selected view augments, never replaces, the complete live inventory.
  return [
    ...new Set([...files, ...capturedSourcePaths(context.snapshots.targetDir)]),
  ]
    .filter((file) => {
      const captured = capturedSourceInput(context.snapshots.targetDir, file);
      return (
        isSupportedPrettierPath(file) &&
        (captured === undefined || captured.entry?.kind === "file")
      );
    })
    .sort(compareCodeUnits);
}

export async function candidateFiles(
  context: CheckRunContext,
  mayUseProject: boolean,
): Promise<string[] | CheckResult> {
  if (context.config.checks.formatting.when === "always") {
    return mayUseProject
      ? projectInventoryFiles(context)
      : managedInventoryFiles(context);
  }
  if (mayUseProject) {
    return [...context.changeSet.files.values()]
      .filter((file) => file.status !== "deleted")
      .map((file) => file.path)
      .sort(compareCodeUnits);
  }
  return relevantFiles(context);
}

export function targetFiles(
  context: CheckRunContext,
  candidates: string[],
): string[] {
  const unsupported = new Set(
    context.snapshots.unsupportedEntries.map((entry) => entry.path),
  );
  return candidates.filter(
    (file) =>
      !isGeneratedLockfile(file) &&
      (!unsupported.has(file) ||
        context.policyForFile("formatting", file, "target").engine ===
          "project"),
  );
}

export function splitFilesByEngine(
  context: CheckRunContext,
  files: string[],
): { managedFiles: ManagedFile[]; projectFiles: string[] } {
  const managedFiles: ManagedFile[] = [];
  const projectFiles: string[] = [];
  for (const file of files) {
    const policy = context.policyForFile("formatting", file, "target");
    if (policy.severity === "off") continue;
    if (policy.engine === "project") projectFiles.push(file);
    else if (isSupportedPrettierPath(file)) {
      managedFiles.push({ file, settings: policy.settings });
    }
  }
  return { managedFiles, projectFiles };
}
