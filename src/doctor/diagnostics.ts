import { trackedRuntimePolicy } from "../hooks/install.js";
import { readHuskyHook } from "../hooks/husky-state.js";
import { shellQuote } from "../hooks/installed-command.js";
import { metadataSizeFailure } from "../inspection/metadata-limit.js";
import { formattingRequirements } from "../checks/prettier/formatting-requirements.js";
import { createFilePolicyResolver } from "../config/file-policy.js";
import { readStagedChangeSet } from "../git/change-set.js";
import { loadConfigFromIndex } from "../config/load-config.js";
import { analyzableLockfiles } from "../checks/vulnerabilities/inventory/select-lockfiles.js";
import { joinSnapshotReaders } from "../git/snapshot-work.js";
import {
  escapeLabelControls,
  inspectWorkspaceInstallations,
} from "./workspace-installation.js";
import { diagnoseProjectEslint } from "./project-eslint.js";
import { readFile, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lintSource } from "@secretlint/core";
import { SECRET_LINT_CONFIG } from "../checks/secrets/config.js";
import { DEFAULT_FORMATTING_SETTINGS } from "../checks/prettier/settings.js";
import { acquireServiceExecutor } from "../service/client.js";
import { LockfileInventoryError } from "../checks/vulnerabilities/inventory/errors.js";
import { parseLockfileInventory } from "../checks/vulnerabilities/inventory/parse-lockfile.js";
import { createOsvClient } from "../checks/vulnerabilities/osv/client.js";
import {
  OsvAnalysisError,
  OsvUnavailableError,
} from "../checks/vulnerabilities/osv/errors.js";
import type { OsvClient } from "../checks/vulnerabilities/osv/types.js";
import { ConfigError, loadConfig } from "../config/load-config.js";
import { GitClient } from "../git/client.js";
import { buildSnapshotPair } from "../git/snapshot.js";
import { inspectRepository } from "../inspection/inspect-repository.js";
import { hasZedbeeScanCommand } from "../hooks/husky.js";
import { readHookData } from "../hooks/read-hook-data.js";
import {
  lefthookFilename,
  hasZedbeeLefthookConfig,
} from "../hooks/lefthook.js";
import { hasZedbeeSimpleGitHooksConfig } from "../hooks/simple-git-hooks.js";
import { hasLefthookRunCommand } from "../hooks/state.js";
import { inspectHookMaintenance } from "../hooks/update-notice.js";
import {
  isSupportedNodeVersion,
  NODE_ENGINE_RANGE,
} from "../runtime/node-support.js";
import { inspectProjectPrettierDiscovery } from "../init/prettier-discovery.js";
import {
  openProjectFormatter,
  resolveProjectPrettierInstallation,
} from "../checks/prettier/project-engine.js";
import {
  readProjectPrettierTrust,
  requireProjectPrettierTrust,
} from "../checks/prettier/project-trust.js";

export const DOCTOR_DIAGNOSTIC_IDS = [
  "git",
  "config",
  "node",
  "snapshot-creation",
  "background-service",
  "workspace-inspection",
  "project-prettier",
  "project-eslint",
  "secretlint-readiness",
  "lockfile-support",
  "osv-connectivity",
  "license-notices",
  "hook-state",
  "online-service-disclosure",
] as const;

export type DiagnosticId = (typeof DOCTOR_DIAGNOSTIC_IDS)[number];

export interface Diagnostic {
  readonly id: string;
  readonly status: "pass" | "warning" | "fail";
  readonly message: string;
  readonly remediation?: string;
}

export interface DiagnosticContext {
  readonly cwd: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly configPath?: string;
  /** Explicit invocation-only consent for the project Prettier probe. */
  readonly projectPrettierTrust?: boolean;
  readonly projectEslintTrust?: boolean;
  readonly signal?: AbortSignal;
}

export type DiagnosticProbe = (
  id: DiagnosticId,
  context: DiagnosticContext,
) => Promise<Diagnostic>;

const failure = (id: DiagnosticId): Diagnostic =>
  Object.freeze({
    id,
    status: "fail",
    message: "The diagnostic could not be completed.",
    remediation:
      "Run zedbee doctor again after correcting the reported setup issue.",
  });

function escapedDiagnostic(diagnostic: Diagnostic): Diagnostic {
  return Object.freeze({
    ...diagnostic,
    message: escapeLabelControls(diagnostic.message),
    ...(diagnostic.remediation === undefined
      ? {}
      : { remediation: escapeLabelControls(diagnostic.remediation) }),
  });
}

export async function runDiagnostics(
  probe: DiagnosticProbe,
  context: DiagnosticContext,
): Promise<readonly Diagnostic[]> {
  const diagnostics: Diagnostic[] = [];
  for (const id of DOCTOR_DIAGNOSTIC_IDS) {
    context.signal?.throwIfAborted();
    try {
      const diagnostic = await probe(id, context);
      context.signal?.throwIfAborted();
      if (
        diagnostic.id !== id ||
        !["pass", "warning", "fail"].includes(diagnostic.status) ||
        diagnostic.message.trim() === ""
      ) {
        diagnostics.push(failure(id));
      } else {
        diagnostics.push(escapedDiagnostic(diagnostic));
      }
    } catch (error) {
      context.signal?.throwIfAborted();
      const sizeFailure = metadataSizeFailure(error);
      diagnostics.push(
        sizeFailure === undefined
          ? failure(id)
          : escapedDiagnostic({
              id,
              status: "fail",
              message:
                sizeFailure.path === undefined
                  ? sizeFailure.message
                  : `${sizeFailure.message} Path: ${sizeFailure.path}.`,
              remediation: sizeFailure.remediation,
            }),
      );
    }
  }
  return Object.freeze(diagnostics);
}

async function repositoryRoot(cwd: string): Promise<string> {
  return (await new GitClient(cwd).run(["rev-parse", "--show-toplevel"]))
    .stdout;
}

async function hookStateDiagnostic(
  root: string,
  huskyOptedOut: boolean,
): Promise<Diagnostic> {
  const { hookUpdate, huskyPreCommit, installedCliCommand } =
    await inspectHookMaintenance(root, huskyOptedOut);
  const hooksPath = await new GitClient(root).run(
    ["config", "--get", "core.hooksPath"],
    { reject: false },
  );
  const configuredPath = hooksPath.stdout.trim();
  const relativeHusky =
    !isAbsolute(configuredPath) &&
    resolve(root, configuredPath) === resolve(root, ".husky/_");
  const cliPath = installedCliCommand?.[1];
  const cli = cliPath === undefined ? "zedbee" : `node ${shellQuote(cliPath)}`;
  const trackedAdvice = `Run the repository's normal Husky setup here. Where supported, run ${cli} init --hook tracked, then review and commit the indicated files.`;
  if (
    !huskyOptedOut &&
    relativeHusky &&
    (hookUpdate === undefined ||
      hookUpdate.code === "HUSKY_DISPATCHER_INACTIVE")
  ) {
    const state = await readHuskyHook(
      root,
      join(root, ".husky/_/pre-commit"),
      "pre-commit",
    );
    if (state?.source !== undefined && state.verification === "inactive")
      return {
        id: "hook-state",
        status: "warning",
        message:
          "The Husky dispatcher is missing or inactive; commits may skip hooks.",
        remediation: trackedAdvice,
      };
  }
  if (hookUpdate !== undefined) {
    return {
      id: "hook-state",
      status: "warning",
      message: hookUpdate.message,
      remediation: hookUpdate.remediation,
    };
  }
  if (huskyPreCommit !== undefined) {
    const owner = huskyPreCommit.shared ? "shared Husky" : "Husky";
    if (huskyPreCommit.active && !huskyPreCommit.shared) {
      if (relativeHusky) {
        const policy = await trackedRuntimePolicy(root);
        if (policy !== "tracked")
          return {
            id: "hook-state",
            status: "warning",
            message: `The Husky hook is active here, but its dispatcher runtime is ${policy === "partial" ? "only partially tracked" : "not tracked"}; fresh worktrees may accept commits without running Swarm.`,
            remediation: trackedAdvice,
          };
      }
    }
    return huskyPreCommit.active
      ? {
          id: "hook-state",
          status: "pass",
          message: `The ${owner} pre-commit hook invokes Zedbee.`,
        }
      : {
          id: "hook-state",
          status: "warning",
          message: huskyOptedOut
            ? "Husky is explicitly disabled in this environment."
            : `The ${owner} pre-commit hook does not invoke Zedbee.`,
          ...(huskyOptedOut
            ? {}
            : {
                remediation: huskyPreCommit.shared
                  ? "Run zedbee init in the main checkout to add Zedbee to the shared hook."
                  : "Run zedbee init to add Zedbee to the existing hook.",
              }),
        };
  }
  const hookOutput = await new GitClient(root).run([
    "rev-parse",
    "--git-path",
    "hooks/pre-commit",
  ]);
  const hookPath = isAbsolute(hookOutput.stdout)
    ? resolve(hookOutput.stdout)
    : resolve(root, hookOutput.stdout);
  const [installedHook, huskyHook, lefthook, manifest] = await Promise.all([
    readHookData(hookPath, true),
    readHookData(join(root, ".husky/pre-commit")),
    readHookData(join(root, await lefthookFilename(root))),
    readHookData(join(root, "package.json")),
  ]);
  if (
    installedHook !== undefined &&
    hasZedbeeScanCommand(installedHook, "pre-commit")
  ) {
    return {
      id: "hook-state",
      status: "pass",
      message: "The active pre-commit path invokes Zedbee.",
    };
  }
  const lefthookConfigured =
    lefthook !== undefined && hasZedbeeLefthookConfig(lefthook);
  if (
    lefthookConfigured &&
    installedHook !== undefined &&
    hasLefthookRunCommand(installedHook)
  ) {
    return {
      id: "hook-state",
      status: "pass",
      message:
        "The active Lefthook pre-commit path invokes the configured Zedbee command.",
    };
  }
  const simpleGitHooksConfigured =
    manifest !== undefined && hasZedbeeSimpleGitHooksConfig(manifest);
  if (lefthookConfigured) {
    return {
      id: "hook-state",
      status: "warning",
      message: "Zedbee is configured but is not active in Git (Lefthook).",
      remediation:
        "After reviewing the project tooling, run lefthook install to activate the configured hook.",
    };
  }
  if (simpleGitHooksConfigured) {
    return {
      id: "hook-state",
      status: "warning",
      message:
        "Zedbee is configured but is not active in Git (simple-git-hooks).",
      remediation:
        "After reviewing the project tooling, run npx --no-install simple-git-hooks to activate the configured hook.",
    };
  }
  if (installedHook !== undefined || huskyHook !== undefined) {
    return {
      id: "hook-state",
      status: "warning",
      message: "A pre-commit hook exists but does not invoke Zedbee.",
      remediation: "Run zedbee init to add Zedbee to the existing hook.",
    };
  }
  return {
    id: "hook-state",
    status: "warning",
    message: "No active Zedbee pre-commit hook is installed.",
    remediation: "Run zedbee init to configure a hook.",
  };
}

async function withSnapshots<T>(
  cwd: string,
  operation: (targetDir: string) => Promise<T>,
): Promise<T> {
  const root = await repositoryRoot(cwd);
  const snapshots = await buildSnapshotPair(root, new GitClient(root));
  try {
    return await operation(snapshots.targetDir);
  } finally {
    await snapshots.cleanup();
  }
}

async function noticesArePresent(): Promise<boolean> {
  const noticesPath = fileURLToPath(
    new URL("../../THIRD_PARTY_NOTICES.md", import.meta.url),
  );
  return (await readFile(noticesPath, "utf8")).trim().length > 0;
}

export interface DefaultDiagnosticDependencies {
  readonly acquireServiceExecutor: typeof acquireServiceExecutor;
  readonly lintSource: typeof lintSource;
  readonly nodeVersion: string;
  readonly parseLockfileInventory: typeof parseLockfileInventory;
  readonly osvClient: OsvClient;
}

const DEFAULT_PROBE_DEPENDENCIES: DefaultDiagnosticDependencies = {
  acquireServiceExecutor,
  lintSource,
  nodeVersion: process.versions.node,
  parseLockfileInventory,
  osvClient: createOsvClient({ timeoutMs: 5_000, retries: 0 }),
};

export function createDefaultDiagnosticProbe(
  overrides: Partial<DefaultDiagnosticDependencies> = {},
): DiagnosticProbe {
  const dependencies = { ...DEFAULT_PROBE_DEPENDENCIES, ...overrides };
  return async (id, context) => {
    switch (id) {
      case "git": {
        await new GitClient(context.cwd).run(["--version"]);
        await repositoryRoot(context.cwd);
        return {
          id,
          status: "pass",
          message: "Git and the repository are available.",
        };
      }
      case "config": {
        const root = await repositoryRoot(context.cwd);
        try {
          await loadConfig(root, context.configPath);
        } catch (error) {
          if (error instanceof ConfigError) {
            return {
              id: "config",
              status: "fail",
              message: error.message,
              remediation: `Correct ${basename(
                error.configPath,
              )} and run zedbee doctor again.`,
            };
          }
          throw error;
        }
        return {
          id,
          status: "pass",
          message: "The Zedbee configuration is valid.",
        };
      }
      case "node":
        return isSupportedNodeVersion(dependencies.nodeVersion)
          ? {
              id,
              status: "pass",
              message: `Node.js satisfies ${NODE_ENGINE_RANGE}.`,
            }
          : {
              id,
              status: "fail",
              message: `Node.js does not satisfy ${NODE_ENGINE_RANGE}.`,
              remediation: `Install a Node.js version matching ${NODE_ENGINE_RANGE}.`,
            };
      case "snapshot-creation":
        await withSnapshots(context.cwd, async () => undefined);
        return {
          id,
          status: "pass",
          message:
            "Snapshot filesystem only: the staged Git snapshot can be created and cleaned up; this does not verify a full scan.",
        };
      case "background-service": {
        try {
          const executor = await dependencies.acquireServiceExecutor();
          try {
            const session = await executor.openSession();
            try {
              const result = await session.run({
                version: 1,
                checkId: "formatting",
                operation: "format-working-source",
                input: {
                  file: "zedbee-doctor-probe.js",
                  source: "const zedbeeDoctor=true",
                  settings: DEFAULT_FORMATTING_SETTINGS,
                },
              });
              if (result !== "const zedbeeDoctor = true;\n")
                throw new Error("Unexpected service probe result.");
            } finally {
              await session.close();
            }
          } finally {
            await executor.close();
          }
          return {
            id,
            status: "pass",
            message:
              "The background service completed a small synthetic formatting task and released its session; this does not verify a full scan.",
          };
        } catch {
          return {
            id,
            status: "fail",
            message:
              "The background service could not complete and clean up its synthetic formatting task.",
            remediation:
              "Check zedbee service status and retry zedbee doctor. Use zedbee scan --no-service to bypass the background service.",
          };
        }
      }
      case "workspace-inspection": {
        const root = await repositoryRoot(context.cwd);
        const { count, readiness } = await withSnapshots(
          context.cwd,
          async (targetDir) => {
            const inspection = await inspectRepository(targetDir);
            return {
              count: inspection.workspaces.length,
              readiness: await inspectWorkspaceInstallations(
                root,
                inspection.workspaces,
              ),
            };
          },
        );
        return {
          id,
          status: readiness.status,
          message: `Workspace inspection found ${count} workspace${count === 1 ? "" : "s"}. ${readiness.summary} Readiness inspected staged declarations and installation metadata in this checkout as data only; no project code was executed. The selected HEAD/index compiler comparison was not run.`,
          remediation: `${readiness.status === "warning" ? "Restore the reported workspace's declared typings in this checkout using its package manager and review any unsupported installation layout. " : ""}Run zedbee scan to verify the selected HEAD/index comparison; readiness does not establish which typings a scan requires.`,
        };
      }
      case "project-eslint": {
        return diagnoseProjectEslint(
          await repositoryRoot(context.cwd),
          context.configPath,
          context.projectEslintTrust === true,
        );
      }
      case "project-prettier": {
        const root = await repositoryRoot(context.cwd);
        const configured = await withSnapshots(
          context.cwd,
          async (targetDir) => {
            const git = new GitClient(root);
            const config = await loadConfigFromIndex(
              root,
              git,
              context.configPath,
            );
            const changeSet = await readStagedChangeSet(git);
            const inspection = await inspectRepository(targetDir);
            const requirements = formattingRequirements(
              inspection,
              createFilePolicyResolver(config, changeSet),
              [...changeSet.files.values()]
                .filter(({ status }) => status !== "deleted")
                .map(({ path }) => path),
            );
            return await Promise.all(
              requirements.projectRoots.map(async (projectRoot) => {
                try {
                  const installation = await resolveProjectPrettierInstallation(
                    root,
                    projectRoot,
                    targetDir,
                  );
                  return {
                    projectRoot,
                    status: "available",
                    version: installation.version,
                  };
                } catch {
                  return { projectRoot, status: "missing", version: undefined };
                }
              }),
            );
          },
        );
        if (configured.some(({ status }) => status !== "available")) {
          return {
            id,
            status: "fail",
            message: `Required project Prettier could not be resolved for ${configured
              .filter(({ status }) => status !== "available")
              .map(({ projectRoot }) => projectRoot)
              .join("; ")} in the selected index.`,
            remediation:
              "Restore the selected workspace's declared, supported Prettier installation or select the managed engine.",
          };
        }
        const discovery =
          configured.length > 0
            ? undefined
            : await inspectProjectPrettierDiscovery(root);
        if (discovery?.status === "failed")
          return {
            id,
            status: "fail",
            message: "Project Prettier setup could not be inspected.",
            remediation:
              "Check workspace manifests and file permissions, then retry.",
          };
        // Optional discovery remains useful for setup; explicitly configured
        // project scopes, however, must all be resolvable in the selected index.
        const discovered =
          configured.length > 0 ? configured : (discovery?.entries ?? []);
        if (discovered.length === 0) {
          return {
            id,
            status: "pass",
            message:
              "No project Prettier setup was detected; formatting uses the managed engine unless configured otherwise. No project configuration was executed.",
          };
        }
        const summary = discovered
          .map((entry) => {
            const location =
              entry.projectRoot === "." ? "root" : entry.projectRoot;
            return `${location}: ${entry.status}${
              entry.version === undefined ? "" : ` ${entry.version}`
            }`;
          })
          .join("; ");
        if (context.projectPrettierTrust !== true) {
          const untrusted = [];
          for (const { projectRoot } of configured) {
            if (
              (await readProjectPrettierTrust(root, projectRoot)) === undefined
            ) {
              untrusted.push(projectRoot === "." ? "root" : projectRoot);
            }
          }
          const explanation =
            untrusted.length > 0
              ? ` Missing execution consent for ${untrusted.join("; ")}.`
              : configured.length > 0
                ? " All required installations are ready and trusted; the execution probe was skipped. For an optional execution probe, rerun doctor with --trust-project-prettier."
                : "";
          return {
            id,
            status: untrusted.length > 0 ? "warning" : "pass",
            message: `Detected project Prettier (${summary}). Configuration was inspected as data only and was not executed.${explanation}`,
            ...(untrusted.length > 0
              ? {
                  remediation:
                    "Review and save project formatting consent with zedbee init, or rerun doctor with --trust-project-prettier for a one-time probe.",
                }
              : {}),
          };
        }
        try {
          const probed: string[] = [];
          // Every discovered project that project mode can route files to is
          // probed, each with a probe file inside its own root so its own
          // configuration and plugins participate in resolution.
          const results = await withSnapshots(
            context.cwd,
            async (targetDir) => {
              for (const entry of discovered) {
                const permit = await requireProjectPrettierTrust(
                  root,
                  entry.projectRoot,
                  true,
                );
                const installation = await resolveProjectPrettierInstallation(
                  root,
                  entry.projectRoot,
                  targetDir,
                );
                const session = await openProjectFormatter({
                  checkoutRoot: await realpath(root),
                  snapshotRoot: targetDir,
                  projectRoot: entry.projectRoot,
                  installation,
                  permit,
                  signal: context.signal ?? new AbortController().signal,
                });
                try {
                  const probeFile =
                    entry.projectRoot === "."
                      ? "zedbee-doctor-probe.ts"
                      : `${entry.projectRoot}/zedbee-doctor-probe.ts`;
                  const result = await session.format(
                    probeFile,
                    "const zedbeeDoctor=true\n",
                  );
                  // A valid formatted response from the selected engine is
                  // enough; a healthy project style may legitimately differ from
                  // Zedbee's default formatting, so no exact bytes are required.
                  if (result.kind !== "formatted" || result.text.length === 0) {
                    throw new Error("Unexpected project probe result.");
                  }
                  probed.push(
                    `${
                      entry.projectRoot === "." ? "root" : entry.projectRoot
                    } (${installation.version})`,
                  );
                } finally {
                  await session.close();
                }
              }
              return probed;
            },
          );
          return {
            id,
            status: "pass",
            message: `Ran each project's Prettier through the same installation and snapshot resolution used by scans and formatted a synthetic file inside every discovered project (${results.join(
              "; ",
            )}); this does not verify a full scan.`,
          };
        } catch {
          return {
            id,
            status: "fail",
            message:
              "The trusted project Prettier probe could not format a synthetic file in every discovered project.",
            remediation:
              "Review the project Prettier installation, configuration, and plugins, then retry zedbee doctor.",
          };
        }
      }
      case "secretlint-readiness": {
        try {
          const result = await dependencies.lintSource({
            source: {
              content: "export const zedbeeSecretlintProbe = true;\n",
              filePath: "zedbee-secretlint-probe.js",
              contentType: "text",
            },
            options: {
              config: SECRET_LINT_CONFIG,
              maskSecrets: true,
              noPhysicFilePath: true,
            },
          });
          if (!Array.isArray(result.messages)) throw new TypeError();
          return {
            id,
            status: "pass",
            message:
              "The Node-native Secretlint engine and fixed recommended preset are ready.",
          };
        } catch {
          return {
            id,
            status: "fail",
            message:
              "The Node-native Secretlint engine could not analyze safe text.",
            remediation:
              "Reinstall Zedbee from a verified package and run zedbee doctor again.",
          };
        }
      }

      case "lockfile-support":
        return withSnapshots(context.cwd, async (targetDir) => {
          const inspection = await inspectRepository(targetDir);
          const lockfiles = analyzableLockfiles(inspection.lockfiles);
          if (lockfiles.length === 0) {
            return {
              id,
              status: "pass",
              message:
                "No supported JavaScript lockfile is present; vulnerability scanning has no dependency inventory.",
            };
          }
          try {
            const inventories = await joinSnapshotReaders(
              lockfiles.map((path) =>
                dependencies.parseLockfileInventory(inspection, path),
              ),
            );
            const count = inventories.reduce(
              (total, inventory) => total + inventory.length,
              0,
            );
            return {
              id,
              status: "pass",
              message: `Lockfile analysis supports ${lockfiles.join(
                ", ",
              )} (${count} resolved dependenc${count === 1 ? "y" : "ies"}).`,
            };
          } catch (error) {
            if (error instanceof LockfileInventoryError) {
              return {
                id,
                status: "fail",
                message: error.message,
                remediation:
                  error.remediation ??
                  "Regenerate the lockfile with a supported package manager and retry.",
              };
            }
            throw error;
          }
        });
      case "osv-connectivity": {
        const root = await repositoryRoot(context.cwd);
        const config = await loadConfig(root, context.configPath);
        const policy = config.checks.vulnerabilities;
        if (policy.severity === "off") {
          return {
            id,
            status: "pass",
            message:
              "OSV connectivity is not required because vulnerability scanning is disabled.",
          };
        }
        try {
          await dependencies.osvClient.probe(
            context.signal ?? new AbortController().signal,
          );
          return {
            id,
            status: "pass",
            message:
              "OSV is reachable using Zedbee's constant synthetic connectivity probe.",
          };
        } catch (error) {
          if (error instanceof OsvUnavailableError) {
            return {
              id,
              status: policy.onUnavailable === "warn" ? "warning" : "fail",
              message: error.message,
              remediation:
                policy.onUnavailable === "warn"
                  ? "Zedbee will warn and allow commits during this outage. Set checks.vulnerabilities.onUnavailable to block for fail-closed behavior."
                  : "Restore OSV connectivity or set checks.vulnerabilities.onUnavailable to warn if commits may continue during outages.",
            };
          }
          if (error instanceof OsvAnalysisError) {
            return {
              id,
              status: "fail",
              message: error.message,
              remediation: "Update Zedbee and run zedbee doctor again.",
            };
          }
          return {
            id,
            status: "fail",
            message:
              "Zedbee could not safely complete the OSV connectivity probe.",
            remediation: "Check network access to api.osv.dev and retry.",
          };
        }
      }
      case "license-notices":
        return (await noticesArePresent())
          ? {
              id,
              status: "pass",
              message: "Third-party license notices are present.",
            }
          : {
              id,
              status: "fail",
              message: "Third-party license notices are empty.",
              remediation: "Reinstall Zedbee from a verified package.",
            };
      case "hook-state": {
        const root = await repositoryRoot(context.cwd);
        return hookStateDiagnostic(root, context.environment.HUSKY === "0");
      }
      case "online-service-disclosure": {
        const root = await repositoryRoot(context.cwd);
        const policy = (await loadConfig(root, context.configPath)).checks
          .vulnerabilities;
        if (policy.severity === "off") {
          return {
            id,
            status: "pass",
            message:
              "Online vulnerability scanning is disabled; Zedbee will not contact OSV.",
          };
        }
        return {
          id,
          status: "warning",
          message: `Online vulnerability checks send package names, exact versions, and ecosystem identifiers to api.osv.dev; source code and file hashes are not sent. OSV outages currently ${
            policy.onUnavailable === "warn"
              ? "warn and allow commits"
              : "block commits"
          }.`,
        };
      }
    }
  };
}

export const defaultDiagnosticProbe: DiagnosticProbe =
  createDefaultDiagnosticProbe();
