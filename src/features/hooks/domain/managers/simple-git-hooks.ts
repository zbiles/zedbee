import { parseManifest, setManifestText } from "../manifest.js";
import { HookInstallationError } from "#src/features/hooks/contract/installation-error.js";
import { isRecord } from "#src/shared/is-record.js";
import type { ScanHookName } from "#src/features/hooks/contract/scan-hook-names.js";
import {
  hasZedbeeScanCommand,
  updateHuskyHook,
  ZEDBEE_COMMAND,
} from "./husky.js";

function record(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value))
    throw new HookInstallationError(
      `${field} in package.json must be an object. Fix it, then rerun zedbee init.`,
    );
  return value;
}

export function updateSimpleGitHooksManifest(
  before: string,
  zedbeeCommand = ZEDBEE_COMMAND,
  hookName: ScanHookName = "pre-commit",
): string {
  const manifest = parseManifest(before);
  const hooksValue = manifest["simple-git-hooks"];
  const hooks =
    hooksValue === undefined ? {} : record(hooksValue, "simple-git-hooks");
  const existing = hooks[hookName];
  if (existing !== undefined && typeof existing !== "string") {
    throw new HookInstallationError(
      `simple-git-hooks.${hookName} in package.json must be text. Fix it, then rerun zedbee init.`,
    );
  }
  return setManifestText(
    before,
    ["simple-git-hooks", hookName],
    updateHuskyHook(existing ?? "", zedbeeCommand, hookName),
  );
}

export function hasZedbeeSimpleGitHooksConfig(
  source: string,
  hookName: ScanHookName = "pre-commit",
): boolean {
  const manifest = parseManifest(source);
  const hooksValue = manifest["simple-git-hooks"];
  if (hooksValue === undefined) return false;
  const hooks = record(hooksValue, "simple-git-hooks");
  const command = hooks[hookName];
  return typeof command === "string" && hasZedbeeScanCommand(command, hookName);
}
