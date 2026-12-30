import { realpath } from "node:fs/promises";
import { formattingRequirements } from "../../../checks/prettier/formatting-requirements.js";
import { openProjectFormatter } from "../../../checks/prettier/project-engine.js";
import { resolveProjectPrettierInstallation } from "../../../checks/prettier/project-installation.js";
import {
  readProjectPrettierTrust,
  requireProjectPrettierTrust,
} from "../../../checks/prettier/project-trust.js";
import { createFilePolicyResolver } from "../../../core/configuration/file-policy.js";
import { loadConfigFromIndex } from "../../../core/configuration/git-config.js";
import { readStagedChangeSet } from "../../../core/git/read-change-set.js";
import { GitClient } from "../../../core/git/client.js";
import { inspectProjectPrettierDiscovery } from "../../init/index.js";
import { inspectRepository } from "../../../core/project/inspect-repository.js";
import { resolveGitRepositoryRoot } from "../../../core/git/repository-root.js";
import { withSnapshots } from "./diagnostic-repository.js";
import type {
  Diagnostic,
  DiagnosticContext,
} from "../contract/diagnostic-types.js";

interface ProjectPrettierEntry {
  readonly projectRoot: string;
  readonly status: string;
  readonly version?: string | undefined;
}

/** Resolves the installation of every project scope the index requires. */
async function configuredProjects(
  root: string,
  context: DiagnosticContext,
): Promise<readonly ProjectPrettierEntry[]> {
  return withSnapshots(context.cwd, async (targetDir) => {
    const git = new GitClient(root);
    const config = await loadConfigFromIndex(root, git, context.configPath);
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
  });
}

function unresolvedProjectsDiagnostic(
  configured: readonly ProjectPrettierEntry[],
): Diagnostic {
  return {
    id: "project-prettier",
    status: "fail",
    message: `Required project Prettier could not be resolved for ${configured
      .filter(({ status }) => status !== "available")
      .map(({ projectRoot }) => projectRoot)
      .join("; ")} in the selected index.`,
    remediation:
      "Restore the selected workspace's declared, supported Prettier installation or select the managed engine.",
  };
}

function summarizeProjects(
  discovered: readonly ProjectPrettierEntry[],
): string {
  return discovered
    .map((entry) => {
      const location = entry.projectRoot === "." ? "root" : entry.projectRoot;
      return `${location}: ${entry.status}${
        entry.version === undefined ? "" : ` ${entry.version}`
      }`;
    })
    .join("; ");
}

/** Reports the inspected setup when project code may not be executed. */
async function inspectedOnlyDiagnostic(
  root: string,
  configured: readonly ProjectPrettierEntry[],
  summary: string,
): Promise<Diagnostic> {
  const untrusted = [];
  for (const { projectRoot } of configured) {
    if ((await readProjectPrettierTrust(root, projectRoot)) === undefined) {
      untrusted.push(projectRoot === "." ? "root" : projectRoot);
    }
  }
  const explanation =
    untrusted.length > 0
      ? ` Missing execution consent for ${untrusted.join("; ")}.`
      : configured.length > 0
        ? " All required installations are ready and trusted; the execution probe was skipped. For an optional execution probe, rerun doctor with --trust prettier."
        : "";
  return {
    id: "project-prettier",
    status: untrusted.length > 0 ? "warning" : "pass",
    message: `Detected project Prettier (${summary}). Configuration was inspected as data only and was not executed.${explanation}`,
    ...(untrusted.length > 0
      ? {
          remediation:
            "Review and save project formatting consent with zedbee init, or rerun doctor with --trust prettier for a one-time probe.",
        }
      : {}),
  };
}

/** Formats a synthetic file in one project and describes the engine used. */
async function formatProbeFile(
  root: string,
  targetDir: string,
  entry: ProjectPrettierEntry,
  context: DiagnosticContext,
): Promise<string> {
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
    const result = await session.format(probeFile, "const zedbeeDoctor=true\n");
    // A valid formatted response from the selected engine is
    // enough; a healthy project style may legitimately differ from
    // Zedbee's default formatting, so no exact bytes are required.
    if (result.kind !== "formatted" || result.text.length === 0) {
      throw new Error("Unexpected project probe result.");
    }
    return `${
      entry.projectRoot === "." ? "root" : entry.projectRoot
    } (${installation.version})`;
  } finally {
    await session.close();
  }
}

async function executedProbeDiagnostic(
  root: string,
  discovered: readonly ProjectPrettierEntry[],
  context: DiagnosticContext,
): Promise<Diagnostic> {
  try {
    const probed: string[] = [];
    // Every discovered project that project mode can route files to is
    // probed, each with a probe file inside its own root so its own
    // configuration and plugins participate in resolution.
    const results = await withSnapshots(context.cwd, async (targetDir) => {
      for (const entry of discovered)
        probed.push(await formatProbeFile(root, targetDir, entry, context));
      return probed;
    });
    return {
      id: "project-prettier",
      status: "pass",
      message: `Ran each project's Prettier through the same installation and snapshot resolution used by scans and formatted a synthetic file inside every discovered project (${results.join(
        "; ",
      )}); this does not verify a full scan.`,
    };
  } catch {
    return {
      id: "project-prettier",
      status: "fail",
      message:
        "The trusted project Prettier probe could not format a synthetic file in every discovered project.",
      remediation:
        "Review the project Prettier installation, configuration, and plugins, then retry zedbee doctor.",
    };
  }
}

export async function diagnoseProjectPrettier(
  context: DiagnosticContext,
): Promise<Diagnostic> {
  const root = await resolveGitRepositoryRoot(context.cwd);
  const configured = await configuredProjects(root, context);
  if (configured.some(({ status }) => status !== "available"))
    return unresolvedProjectsDiagnostic(configured);
  const discovery =
    configured.length > 0
      ? undefined
      : await inspectProjectPrettierDiscovery(root);
  if (discovery?.status === "failed")
    return {
      id: "project-prettier",
      status: "fail",
      message: "Project Prettier setup could not be inspected.",
      remediation:
        "Check workspace manifests and file permissions, then retry.",
    };
  // Optional discovery remains useful for setup; explicitly configured
  // project scopes, however, must all be resolvable in the selected index.
  const discovered: readonly ProjectPrettierEntry[] =
    configured.length > 0 ? configured : (discovery?.entries ?? []);
  if (discovered.length === 0) {
    return {
      id: "project-prettier",
      status: "pass",
      message:
        "No project Prettier setup was detected; formatting uses the managed engine unless configured otherwise. No project configuration was executed.",
    };
  }
  const summary = summarizeProjects(discovered);
  if (context.projectPrettierTrust !== true)
    return inspectedOnlyDiagnostic(root, configured, summary);
  return executedProbeDiagnostic(root, discovered, context);
}
