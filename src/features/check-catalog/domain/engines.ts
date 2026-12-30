import pythonPins from "../../../checks/python/pins.json" with { type: "json" };
import type { ResolvedConfig } from "../../../core/configuration/resolved-config.js";
import type {
  ChecksDescriptionContext,
  FormattingEngines,
  EffectiveEngines,
} from "./contract.js";
import { describeManagedEngine } from "./catalog.js";
import { inspectProjectPrettierDiscovery } from "../../init/index.js";
import { PYTHON_TARGET_ID } from "../../../checks/python/adapters.js";
import type { CheckId } from "../../../core/catalog/check-ids.js";
import type { CheckDescription } from "../../../checks/contract/description.js";
import type { ChecksCommandDependencies } from "./contract.js";
import type { SelectedCheckApplicability } from "./inspection.js";

/** Whether the root policy or any override selects this engine. */
export function configuresEngine(
  config: ResolvedConfig,
  checkId: "formatting" | "lint",
  engine: "managed" | "project",
): boolean {
  return (
    config.checks[checkId].engine === engine ||
    config.overrides.some(
      (override) => override.checks[checkId]?.engine === engine,
    )
  );
}

function summarizeFormattingEngines(
  effectiveFormattingEngines: EffectiveEngines,
  engineVersions: Map<string, string>,
): CheckDescription["engine"] {
  return effectiveFormattingEngines.length === 0
    ? describeManagedEngine("formatting", engineVersions)
    : effectiveFormattingEngines.length === 1
      ? Object.freeze({
          name: effectiveFormattingEngines[0]!.name,
          version: effectiveFormattingEngines[0]!.version,
          license: effectiveFormattingEngines[0]!.license,
        })
      : Object.freeze({
          name: "Mixed Prettier engines",
          version: `${effectiveFormattingEngines.length} configurations`,
          license: "mixed",
        });
}

export async function resolveFormattingEngines({
  repositoryRoot,
  config,
  selectedFormatting,
  engineVersions,
  dependencies,
}: {
  readonly repositoryRoot: string;
  readonly config: ResolvedConfig;
  readonly selectedFormatting: SelectedCheckApplicability["selectedFormatting"];
  readonly engineVersions: Map<string, string>;
  readonly dependencies: ChecksCommandDependencies;
}): Promise<FormattingEngines> {
  const formattingUsesProject =
    selectedFormatting === undefined
      ? configuresEngine(config, "formatting", "project")
      : selectedFormatting.projects.length > 0;
  const discovery =
    formattingUsesProject && selectedFormatting === undefined
      ? await inspectProjectPrettierDiscovery(
          repositoryRoot,
          dependencies.discoverProjectPrettier,
        )
      : undefined;
  const discoveredProjectPrettier =
    selectedFormatting?.projects ?? discovery?.entries ?? [];
  const formattingUsesManaged =
    selectedFormatting?.managed ??
    configuresEngine(config, "formatting", "managed");
  const effectiveFormattingEngines = Object.freeze([
    ...(formattingUsesManaged
      ? [
          Object.freeze({
            kind: "managed" as const,
            projectRoot: ".",
            ...describeManagedEngine("formatting", engineVersions),
          }),
        ]
      : []),
    ...discoveredProjectPrettier.map((entry) =>
      Object.freeze({
        kind: "project" as const,
        projectRoot: entry.projectRoot,
        name: "Project Prettier",
        version: entry.version ?? entry.status,
        license: "project-installed",
      }),
    ),
    ...(formattingUsesProject && discoveredProjectPrettier.length === 0
      ? [
          Object.freeze({
            kind: "project" as const,
            projectRoot: ".",
            name: "Project Prettier",
            version: discovery?.status === "failed" ? "unavailable" : "missing",
            license: "project-installed",
          }),
        ]
      : []),
  ]);
  return {
    usesProject: formattingUsesProject,
    discoveryFailed: discovery?.status === "failed",
    effective: effectiveFormattingEngines,
    summary: summarizeFormattingEngines(
      effectiveFormattingEngines,
      engineVersions,
    ),
  };
}

/** Which analyzers run for a check: its native one, the Python one, or both. */
export interface SelectedAnalyzers {
  readonly python: boolean;
  readonly native: boolean;
}

export function describeEngine(
  id: CheckId,
  selected: SelectedAnalyzers,
  { formatting, engineVersions }: ChecksDescriptionContext,
): CheckDescription["engine"] {
  const nativeEngine =
    id === "formatting"
      ? formatting.summary
      : describeManagedEngine(id, engineVersions);
  if (!selected.python) return nativeEngine;
  const pythonEngine =
    id === "readabilityComplexity"
      ? {
          name: "Lezer Python",
          version: pythonPins.parserInputs["@lezer/python"],
        }
      : { name: "Ruff", version: pythonPins.ruffVersion };
  return selected.native
    ? {
        name: `${nativeEngine.name} + ${pythonEngine.name}`,
        version: `${nativeEngine.version} / ${pythonEngine.version}`,
        license: "mixed",
      }
    : { ...pythonEngine, license: "MIT" };
}

export function describeEffectiveFormattingEngines(
  selected: SelectedAnalyzers,
  effective: EffectiveEngines,
): EffectiveEngines {
  return selected.python
    ? [
        ...(selected.native ? effective : []),
        {
          kind: "managed" as const,
          projectRoot: PYTHON_TARGET_ID,
          name: "Ruff",
          version: pythonPins.ruffVersion,
          license: "MIT",
        },
      ]
    : effective;
}
