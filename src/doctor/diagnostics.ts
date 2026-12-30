import { LIMITS } from "../settings/limits.js";
import { Environment } from "../settings/environment.js";
import { metadataSizeFailure } from "../project/metadata-limit.js";
import { loadConfig } from "../configuration/load-config.js";
import { ConfigError } from "../configuration/config-error.js";
import {
  escapeLabelControls,
  inspectWorkspaceInstallations,
} from "./workspace-installation.js";
import { diagnoseProjectEslint } from "./project-eslint.js";
import { diagnoseProjectPrettier } from "./project-prettier.js";
import { hookStateDiagnostic } from "./hook-state.js";
import { resolveGitRepositoryRoot } from "../git/repository-root.js";
import { withSnapshots } from "./diagnostic-repository.js";
import {
  probeLockfileSupport,
  probeOnlineServiceDisclosure,
  probeOsvConnectivity,
} from "./vulnerability-diagnostics.js";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { lintSource } from "@secretlint/core";
import { SECRET_LINT_CONFIG } from "../checks/secrets/config.js";
import { DEFAULT_FORMATTING_SETTINGS } from "../configuration/checks/formatting.js";
import { acquireServiceExecutor } from "../service/client.js";
import { parseLockfileInventory } from "../checks/vulnerabilities/inventory/parse-lockfile.js";
import { createOsvClient } from "../checks/vulnerabilities/osv/client.js";
import type { OsvClient } from "../checks/vulnerabilities/osv/types.js";
import { GitClient } from "../git/client.js";
import { inspectRepository } from "../project/inspect-repository.js";
import {
  isSupportedNodeVersion,
  NODE_ENGINE_RANGE,
} from "../platform/node-support.js";
import { countLabel } from "../shared/count-label.js";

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
  osvClient: createOsvClient({ timeoutMs: LIMITS.osv.probeMs, retries: 0 }),
};

async function probeGit(context: DiagnosticContext): Promise<Diagnostic> {
  await new GitClient(context.cwd).run(["--version"]);
  await resolveGitRepositoryRoot(context.cwd);
  return {
    id: "git",
    status: "pass",
    message: "Git and the repository are available.",
  };
}

async function probeConfig(context: DiagnosticContext): Promise<Diagnostic> {
  const root = await resolveGitRepositoryRoot(context.cwd);
  try {
    await loadConfig(root, context.configPath);
  } catch (error) {
    if (error instanceof ConfigError) {
      return {
        id: "config",
        status: "fail",
        message: error.message,
        remediation:
          error.code === "CONFIG_OUTDATED"
            ? "Run zedbee init, then stage the upgraded settings."
            : `Correct ${basename(error.configPath)} and run zedbee doctor again.`,
      };
    }
    throw error;
  }
  return {
    id: "config",
    status: "pass",
    message: "The Zedbee configuration is valid.",
  };
}

async function probeNode(
  _context: DiagnosticContext,
  dependencies: DefaultDiagnosticDependencies,
): Promise<Diagnostic> {
  return isSupportedNodeVersion(dependencies.nodeVersion)
    ? {
        id: "node",
        status: "pass",
        message: `Node.js satisfies ${NODE_ENGINE_RANGE}.`,
      }
    : {
        id: "node",
        status: "fail",
        message: `Node.js does not satisfy ${NODE_ENGINE_RANGE}.`,
        remediation: `Install a Node.js version matching ${NODE_ENGINE_RANGE}.`,
      };
}

async function probeSnapshotCreation(
  context: DiagnosticContext,
): Promise<Diagnostic> {
  await withSnapshots(context.cwd, async () => undefined);
  return {
    id: "snapshot-creation",
    status: "pass",
    message:
      "Snapshot filesystem only: the staged Git snapshot can be created and cleaned up; this does not verify a full scan.",
  };
}

async function probeBackgroundService(
  _context: DiagnosticContext,
  dependencies: DefaultDiagnosticDependencies,
): Promise<Diagnostic> {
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
      id: "background-service",
      status: "pass",
      message:
        "The background service completed a small synthetic formatting task and released its session; this does not verify a full scan.",
    };
  } catch {
    return {
      id: "background-service",
      status: "fail",
      message:
        "The background service could not complete and clean up its synthetic formatting task.",
      remediation:
        "Check zedbee service status and retry zedbee doctor. Use zedbee scan --no-service to bypass the background service.",
    };
  }
}

async function probeWorkspaceInspection(
  context: DiagnosticContext,
): Promise<Diagnostic> {
  const root = await resolveGitRepositoryRoot(context.cwd);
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
    id: "workspace-inspection",
    status: readiness.status,
    message: `Workspace inspection found ${countLabel(count, "workspace")}. ${readiness.summary} Readiness inspected staged declarations and installation metadata in this checkout as data only; no project code was executed. The selected HEAD/index compiler comparison was not run.`,
    remediation: `${readiness.status === "warning" ? "Restore the reported workspace's declared typings in this checkout using its package manager and review any unsupported installation layout. " : ""}Run zedbee scan to verify the selected HEAD/index comparison; readiness does not establish which typings a scan requires.`,
  };
}

async function probeProjectEslint(
  context: DiagnosticContext,
): Promise<Diagnostic> {
  return diagnoseProjectEslint(
    await resolveGitRepositoryRoot(context.cwd),
    context.configPath,
    context.projectEslintTrust === true,
  );
}

async function probeSecretlint(
  _context: DiagnosticContext,
  dependencies: DefaultDiagnosticDependencies,
): Promise<Diagnostic> {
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
      id: "secretlint-readiness",
      status: "pass",
      message:
        "The Node-native Secretlint engine and fixed recommended preset are ready.",
    };
  } catch {
    return {
      id: "secretlint-readiness",
      status: "fail",
      message: "The Node-native Secretlint engine could not analyze safe text.",
      remediation:
        "Reinstall Zedbee from a verified package and run zedbee doctor again.",
    };
  }
}

async function noticesArePresent(): Promise<boolean> {
  const noticesPath = fileURLToPath(
    new URL("../../THIRD_PARTY_NOTICES.md", import.meta.url),
  );
  return (await readFile(noticesPath, "utf8")).trim().length > 0;
}

async function probeLicenseNotices(): Promise<Diagnostic> {
  return (await noticesArePresent())
    ? {
        id: "license-notices",
        status: "pass",
        message: "Third-party license notices are present.",
      }
    : {
        id: "license-notices",
        status: "fail",
        message: "Third-party license notices are empty.",
        remediation: "Reinstall Zedbee from a verified package.",
      };
}

async function probeHookState(context: DiagnosticContext): Promise<Diagnostic> {
  const root = await resolveGitRepositoryRoot(context.cwd);
  return hookStateDiagnostic(
    root,
    new Environment(context.environment).huskyDisabled,
  );
}

const DEFAULT_PROBES: Readonly<
  Record<
    DiagnosticId,
    (
      context: DiagnosticContext,
      dependencies: DefaultDiagnosticDependencies,
    ) => Promise<Diagnostic>
  >
> = {
  git: probeGit,
  config: probeConfig,
  node: probeNode,
  "snapshot-creation": probeSnapshotCreation,
  "background-service": probeBackgroundService,
  "workspace-inspection": probeWorkspaceInspection,
  "project-prettier": diagnoseProjectPrettier,
  "project-eslint": probeProjectEslint,
  "secretlint-readiness": probeSecretlint,
  "lockfile-support": probeLockfileSupport,
  "osv-connectivity": probeOsvConnectivity,
  "license-notices": probeLicenseNotices,
  "hook-state": probeHookState,
  "online-service-disclosure": probeOnlineServiceDisclosure,
};

export function createDefaultDiagnosticProbe(
  overrides: Partial<DefaultDiagnosticDependencies> = {},
): DiagnosticProbe {
  const dependencies = { ...DEFAULT_PROBE_DEPENDENCIES, ...overrides };
  return async (id, context) => DEFAULT_PROBES[id](context, dependencies);
}

export const defaultDiagnosticProbe: DiagnosticProbe =
  createDefaultDiagnosticProbe();
