import { canonicalPath } from "../../../core/platform/canonical-path.js";
import { parseManifest } from "./manifest.js";
import { HookInstallationError } from "../contract/installation-error.js";
import { isRecord } from "../../../shared/is-record.js";
import { hookFile } from "../data/hook-files.js";
import { checkoutsWithoutHusky } from "../data/other-checkouts.js";
import {
  customHooksIntegration,
  rawHooksIntegration,
} from "./integrations/direct-hooks.js";
import {
  existingHuskyIntegration,
  huskyIntegration,
} from "./integrations/husky.js";
import type {
  DetectedHookIntegration,
  HookCommands,
  HookIntegration,
} from "./integrations/integration.js";
import { lefthookIntegration } from "./integrations/lefthook.js";
import { BLOCKED_HOOKS, noHooksIntegration } from "./integrations/no-hooks.js";
import { sharedHuskyOwner } from "../data/managers/shared-owner.js";
import { simpleGitHooksIntegration } from "./integrations/simple-git-hooks.js";
import { newHuskyIntegration } from "./integrations/tracked-husky.js";
import { mergeHookCommand, ZEDBEE_COMMAND } from "./managers/husky.js";
import { exitBeforeScan } from "./managers/scan-placement.js";
import type { InitHookChoice, ResolvedHookChoice } from "../contract/types.js";

const INTEGRATIONS: Readonly<Record<ResolvedHookChoice, HookIntegration>> = {
  custom: customHooksIntegration,
  husky: huskyIntegration,
  lefthook: lefthookIntegration,
  "simple-git-hooks": simpleGitHooksIntegration,
  raw: rawHooksIntegration,
  none: noHooksIntegration,
};

/** Managers win over raw hooks; the first match owns the repository's hooks. */
const DETECTION_ORDER = [
  "husky",
  "lefthook",
  "simple-git-hooks",
  "raw",
] as const satisfies readonly ResolvedHookChoice[];

type Manifest = Record<string, unknown> | undefined;

async function packageData(root: string): Promise<Manifest> {
  const file = await hookFile(root, "package.json");
  if (file === undefined) return undefined;
  return parseManifest(file.contents);
}

function dependencyNames(manifest: Manifest): Set<string> {
  const names = new Set<string>();
  for (const field of ["dependencies", "devDependencies"] as const) {
    const value = manifest?.[field];
    if (isRecord(value)) Object.keys(value).forEach((name) => names.add(name));
  }
  return names;
}

/** Data-only selection shared by setup and read-only hook maintenance advice. */
export async function detectHookChoice(
  root: string,
  inspected?: { readonly manifest: Manifest },
): Promise<ResolvedHookChoice> {
  if (
    inspected === undefined &&
    (await sharedHuskyOwner(root).catch(() => undefined))
  )
    return "husky";
  try {
    // A configured hooks path decides before package.json has to be readable.
    const unread = {
      root,
      manifest: undefined,
      dependencies: new Set<string>(),
    };
    if (await customHooksIntegration.detects(unread)) return "custom";
  } catch {
    return "none";
  }
  const manifest =
    inspected === undefined ? await packageData(root) : inspected.manifest;
  const project = { root, manifest, dependencies: dependencyNames(manifest) };
  for (const choice of DETECTION_ORDER)
    if (await INTEGRATIONS[choice].detects(project)) return choice;
  return "none";
}

/** Husky for this repository only, leaving its runtime out of Git. */
async function integrateRepositoryHusky(
  repositoryRoot: string,
  commands: HookCommands,
): Promise<DetectedHookIntegration> {
  const existing = await detectHookChoice(repositoryRoot);
  if (existing === "raw" || existing === "none")
    return newHuskyIntegration(repositoryRoot, commands, false);
  if (existing !== "husky")
    throw new HookInstallationError(
      `This repository already runs its hooks with ${existing}. Rerun zedbee init with --hook auto to use it.`,
    );
  return existingHuskyIntegration(repositoryRoot, commands, "repository");
}

/** Husky with a committed runtime, unless another manager owns the hooks. */
async function integrateTrackedHusky(
  repositoryRoot: string,
  commands: HookCommands,
): Promise<DetectedHookIntegration> {
  const existing = await detectHookChoice(repositoryRoot);
  if (existing === "raw" || existing === "none")
    return newHuskyIntegration(repositoryRoot, commands, true);
  if (existing !== "husky")
    return INTEGRATIONS[existing].integrate(repositoryRoot, commands);
  return existingHuskyIntegration(repositoryRoot, commands, "tracked");
}

/** Prefers a committed Husky runtime, because Git skips one a worktree lacks. */
async function integrateDetectedHusky(
  repositoryRoot: string,
  commands: HookCommands,
): Promise<DetectedHookIntegration> {
  try {
    return await existingHuskyIntegration(repositoryRoot, commands, "tracked");
  } catch {
    // A customized or partly configured Husky keeps the setup it has.
    return existingHuskyIntegration(repositoryRoot, commands, "refresh");
  }
}

/** Says where a project's own commands can finish a hook without a scan. */
function earlyExitNotices({
  change,
  changes = [],
}: DetectedHookIntegration): readonly string[] {
  return [change, ...changes].flatMap((file) => {
    if (
      file === undefined ||
      !/(?:^|\/)pre-(?:merge-)?commit$/u.test(file.relativePath)
    )
      return [];
    const line = exitBeforeScan(file.after);
    return line === undefined
      ? []
      : [
          `${file.relativePath} can exit on line ${line}, before the scan. Commits that exit there are not scanned.`,
        ];
  });
}

/** Names the checkouts that run no hooks after setup changes the hooks path. */
async function otherCheckoutNotices(
  root: string,
  { hooksPathChange }: DetectedHookIntegration,
): Promise<readonly string[]> {
  if (hooksPathChange === undefined) return [];
  const paths = await checkoutsWithoutHusky(root);
  return paths.length === 0
    ? []
    : [
        `Git uses one hooks setting for every checkout of this repository. Commits in these checkouts run no hooks until they have the new .husky files: ${paths.join(", ")}. Use --hook raw to cover every checkout now.`,
      ];
}

function withNotices(
  integration: DetectedHookIntegration,
  notices: readonly string[],
): DetectedHookIntegration {
  if (notices.length === 0) return integration;
  const { activation } = integration;
  return {
    ...integration,
    activation: {
      ...activation,
      message: [activation.message, ...notices].join(" "),
      ...(activation.interactiveMessage === undefined
        ? {}
        : {
            interactiveMessage: [activation.interactiveMessage, ...notices]
              .join(" ")
              .trim(),
          }),
      notices: [...(activation.notices ?? []), ...notices],
    },
  };
}

async function integrateHooks(
  repositoryRoot: string,
  requested: InitHookChoice,
  command: string,
  mergeCommand: string,
): Promise<DetectedHookIntegration> {
  const commands: HookCommands = {
    "pre-commit": command,
    "pre-merge-commit": mergeCommand,
  };
  if (requested === "repository")
    return integrateRepositoryHusky(repositoryRoot, commands);
  if (requested === "tracked")
    return integrateTrackedHusky(repositoryRoot, commands);
  const hook =
    requested === "auto" ? await detectHookChoice(repositoryRoot) : requested;
  if (
    requested === "auto" &&
    hook === "husky" &&
    (await sharedHuskyOwner(repositoryRoot).catch(() => undefined)) ===
      undefined
  )
    return integrateDetectedHusky(repositoryRoot, commands);
  if (requested === "auto" && hook === "none") return BLOCKED_HOOKS;
  return INTEGRATIONS[hook].integrate(repositoryRoot, commands);
}

export async function detectHookIntegration(
  repositoryRoot: string,
  requested: InitHookChoice,
  command = ZEDBEE_COMMAND,
  mergeCommand = mergeHookCommand(command),
): Promise<DetectedHookIntegration> {
  const root = await canonicalPath(repositoryRoot);
  const integration = await integrateHooks(
    root,
    requested,
    command,
    mergeCommand,
  );
  return withNotices(integration, [
    ...earlyExitNotices(integration),
    ...(await otherCheckoutNotices(root, integration)),
  ]);
}
