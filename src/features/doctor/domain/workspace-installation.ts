import { LIMITS } from "../../../shared/settings/limits.js";
import { resolve } from "node:path";
import { isContainedPath } from "../../../shared/repository-path.js";
import type { WorkspaceInspection } from "../../../core/project/types.js";
import { InstallationProbe } from "../data/installation-probe.js";

interface InstallationGap {
  readonly workspace: string;
  readonly name: string;
  readonly kind: "missing" | "unverified";
}

interface WorkspaceInstallationReadiness {
  readonly status: "pass" | "warning";
  readonly summary: string;
}

const UNSAFE_LABEL_CHARACTER = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

export function escapeLabelControls(value: string): string {
  return value.replace(
    UNSAFE_LABEL_CHARACTER,
    (character) => `\\u{${character.codePointAt(0)!.toString(16)}}`,
  );
}

export function workspaceLabel(relativeRoot: string): string {
  return relativeRoot === "." ? "root" : escapeLabelControls(relativeRoot);
}

type InspectedWorkspace = Pick<
  WorkspaceInspection,
  "relativeRoot" | "dependencyDeclarations"
>;

/** The first gaps found, and how many there were in all. */
class InstallationGaps {
  readonly #listed: InstallationGap[] = [];
  #count = 0;

  get count(): number {
    return this.#count;
  }

  add(gap: InstallationGap): void {
    this.#count++;
    if (this.#listed.length < LIMITS.doctor.reportedGaps)
      this.#listed.push(gap);
  }

  describe(): string[] {
    const parts = (["missing", "unverified"] as const).flatMap((kind) =>
      this.#describeKind(kind),
    );
    const unlisted = this.#count - this.#listed.length;
    if (unlisted > 0)
      parts.push(`${unlisted} additional installation gaps are not listed.`);
    return parts;
  }

  #describeKind(kind: InstallationGap["kind"]): string[] {
    const grouped = new Map<string, string[]>();
    for (const entry of this.#listed) {
      if (entry.kind !== kind) continue;
      const names = grouped.get(entry.workspace) ?? [];
      names.push(entry.name);
      grouped.set(entry.workspace, names);
    }
    if (grouped.size === 0) return [];
    const locations = [...grouped].map(
      ([workspace, names]) =>
        `${workspaceLabel(workspace)}: ${names.join(", ")}`,
    );
    return [
      `${kind === "missing" ? "Missing" : "Readiness could not verify"} declared @types packages (${locations.join("; ")}).`,
    ];
  }
}

/** Selects declared typings until the shared declaration budget runs out. */
class DeclaredTypings {
  #inspected = 0;
  #limited = false;
  #exhausted = false;

  /** Whether some declaration was skipped by a bound. */
  get limited(): boolean {
    return this.#limited;
  }

  get exhausted(): boolean {
    return this.#exhausted;
  }

  names(workspace: InspectedWorkspace): string[] {
    const names = new Set<string>();
    for (const { section, name } of workspace.dependencyDeclarations) {
      if (++this.#inspected > LIMITS.doctor.declarations) {
        this.#limited = this.#exhausted = true;
        return [];
      }
      // Optional packages and peers may legitimately be absent. This deliberately
      // checks declared typings only, not every tool or source import.
      if (
        !["dependencies", "devDependencies"].includes(section) ||
        !name.startsWith("@types/")
      )
        continue;
      if (name.length > 214 || !/^@types\/[a-z0-9][a-z0-9._-]*$/iu.test(name)) {
        this.#limited = true;
        continue;
      }
      names.add(name);
    }
    return [...names].sort();
  }
}

/** Records gaps for every workspace; returns whether a bound cut it short. */
async function collectGaps(
  probe: InstallationProbe,
  workspaces: readonly InspectedWorkspace[],
  gaps: InstallationGaps,
): Promise<boolean> {
  const typings = new DeclaredTypings();
  let limited = workspaces.length > LIMITS.doctor.workspaces;
  for (const workspace of workspaces.slice(0, LIMITS.doctor.workspaces)) {
    const project = resolve(probe.checkout, workspace.relativeRoot);
    if (
      !isContainedPath(probe.checkout, project) ||
      workspace.relativeRoot.length > 512
    ) {
      limited = true;
      continue;
    }
    for (const name of typings.names(workspace)) {
      const outcome = await probe.findPackage(project, name);
      if (outcome !== "present")
        gaps.add({ workspace: workspace.relativeRoot, name, kind: outcome });
      if (probe.spent && (limited || typings.limited || probe.limited))
        return true;
    }
    if (typings.exhausted) return true;
  }
  return limited || typings.limited || probe.limited;
}

/** Check selected declarations against this checkout's bounded installation
 * surface. A present manifest is a setup hint, never compiler comparability. */
// Readiness inspects metadata only: no imports, compiler programs, package
// contents, directory enumeration, version resolution, or network requests.
export async function inspectWorkspaceInstallations(
  repositoryRoot: string,
  workspaces: readonly InspectedWorkspace[],
): Promise<WorkspaceInstallationReadiness> {
  const probe = await InstallationProbe.open(repositoryRoot);
  const gaps = new InstallationGaps();
  const limited = await collectGaps(probe, workspaces, gaps);
  const parts = gaps.describe();
  if (limited)
    parts.push(
      "The bounded declared @types readiness inspection was not completed.",
    );
  return {
    status: gaps.count > 0 || limited ? "warning" : "pass",
    summary:
      parts.length > 0
        ? parts.join(" ")
        : "Declared @types package manifests are available within the supported installation scope.",
  };
}
