import { usesProjectEngine } from "../../../core/configuration/project-engine.js";
import { checkDefinition } from "../../../core/catalog/check-definitions.js";
import type { ScanMode } from "../../../core/catalog/scan-mode.js";
import {
  type ArtifactKind,
  type CheckInputContract,
  inputContractFor,
} from "./input-contract.js";
import type { FilePolicyResolver } from "../../../core/configuration/file-policy.js";
import { CHECK_IDS } from "../../../core/catalog/check-ids.js";
import type { PathExclusion } from "../../../core/configuration/resolved-config.js";
import type { CheckId } from "../../../core/catalog/check-ids.js";
import type { UnsupportedIndexEntry } from "../../../core/git/snapshot/pair.js";
import { UNSAFE_PATH_CHARACTER } from "../../../shared/repository-path.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import type { ChangeSet } from "../../../core/git/change-set.js";
import { hasUnsupportedName } from "../../../core/project/source-paths.js";
import type { RepositoryInspection } from "../../../core/project/types.js";
import type { ScanFailureInput } from "../../../core/git/snapshot/cleanup-failure.js";

interface UnsupportedInputDecision {
  readonly path: string;
  readonly artifact: Exclude<ArtifactKind, "text">;
  readonly affectedChecks: readonly CheckId[];
}

function cannotAnalyze(
  contract: CheckInputContract,
  path: string,
  artifact: Exclude<ArtifactKind, "text">,
): boolean {
  return (
    contract.supportsPath(path) && !contract.acceptedArtifacts.has(artifact)
  );
}

function decisionForEntry(
  entry: UnsupportedIndexEntry,
  policyForFile: FilePolicyResolver,
  checkIds: readonly CheckId[],
): UnsupportedInputDecision | undefined {
  const artifact: Exclude<ArtifactKind, "text"> = entry.kind;
  const affectedChecks = Object.freeze(
    checkIds
      .filter((checkId) => {
        const contract = inputContractFor(checkId);
        // Project parser and ignore classification must happen inside the
        // trusted formatter session; managed extensions cannot decide it.
        if (
          checkDefinition(checkId)?.projectEngine === "prettier" &&
          usesProjectEngine(policyForFile(checkId, entry.path, "target"))
        )
          return false;
        return (
          cannotAnalyze(contract, entry.path, artifact) &&
          policyForFile(checkId, entry.path, "target").severity !== "off"
        );
      })
      .sort(compareCodeUnits),
  );
  if (affectedChecks.length === 0) return undefined;
  return Object.freeze({
    path: entry.path,
    artifact,
    affectedChecks,
  });
}

function planUnsupportedInputs(
  entries: readonly UnsupportedIndexEntry[],
  changedPaths: ReadonlySet<string>,
  policyForFile: FilePolicyResolver,
  checkIds: readonly CheckId[] = CHECK_IDS,
): readonly UnsupportedInputDecision[] {
  return Object.freeze(
    [...entries]
      .filter((entry) => changedPaths.has(entry.path))
      .sort(
        (left, right) =>
          compareCodeUnits(left.path, right.path) ||
          compareCodeUnits(left.kind, right.kind),
      )
      .flatMap((entry) => {
        const decision = decisionForEntry(entry, policyForFile, checkIds);
        return decision === undefined ? [] : [decision];
      }),
  );
}

function failureForDecision(
  decision: UnsupportedInputDecision,
  mode: ScanMode,
): ScanFailureInput {
  const committed = mode === "base";
  const change = mode === "worktree" ? "changed" : "staged";
  switch (decision.artifact) {
    case "git-lfs-pointer":
      return {
        code: "GIT_LFS_POINTER",
        message: committed
          ? "Zedbee cannot inspect a Git LFS pointer in the committed target."
          : `Zedbee cannot inspect a ${change} Git LFS pointer.`,
        path: decision.path,
        remediation: committed
          ? "Validate the referenced Git LFS object separately. To scan this path with Zedbee, deliberately convert an appropriate text file to ordinary Git tracking, review and commit it, then rerun the scan."
          : "Staging a file tracked by Git LFS creates another pointer. Validate the referenced object separately. To scan this path with Zedbee, deliberately convert an appropriate text file to ordinary Git tracking, then review, stage, and scan again.",
      };
    case "submodule":
      return {
        code: "GIT_SUBMODULE_UNAVAILABLE",
        message: committed
          ? "Zedbee cannot inspect a Git submodule pointer in the committed target."
          : `Zedbee cannot inspect a ${change} Git submodule pointer.`,
        path: decision.path,
        remediation:
          "Validate the referenced submodule commit separately or remove the submodule change from this commit, then rerun the scan.",
      };
    case "binary":
      return {
        code: "UNSUPPORTED_BINARY_INPUT",
        message: committed
          ? "Zedbee cannot analyze this binary file in the committed target with the enabled checks."
          : `Zedbee cannot analyze this ${change} binary file with the enabled checks.`,
        path: decision.path,
        remediation: committed
          ? "Commit valid text at this path or remove it from the committed target, then rerun the scan."
          : `${mode === "worktree" ? "Use" : "Stage"} valid text at this path or remove it from the ${mode === "worktree" ? "working-tree" : "staged"} change, then rerun the scan.`,
      };
  }
}

/** Matches exactly this path, whatever characters its name has. */
function literalPattern(path: string): string {
  return path.replace(/[!#()*+?@[\\\]{|}]/gu, "\\$&");
}

export interface UnsupportedEntries {
  readonly failures: readonly ScanFailureInput[];
  /**
   * Set when no check needs these files as source, so leaving them out lets
   * every check read the rest.
   */
  readonly exclusion?: PathExclusion;
}

export function inspectUnsupportedEntries(
  entries: readonly UnsupportedIndexEntry[],
  scan: {
    readonly changedPaths: ReadonlySet<string>;
    readonly policyForFile: FilePolicyResolver;
    readonly mode: ScanMode;
    readonly checkIds?: readonly CheckId[];
  },
): UnsupportedEntries {
  const { changedPaths, policyForFile, mode, checkIds } = scan;
  const decisions = planUnsupportedInputs(
    entries,
    changedPaths,
    policyForFile,
    checkIds,
  );
  const failures = decisions.map((decision) => {
    const failure = failureForDecision(decision, mode);
    return {
      ...failure,
      remediation: `${failure.remediation} To leave it out on purpose, add it to "exclusions" in .zedbeerc.jsonc for: ${decision.affectedChecks.join(", ")}.`,
    };
  });
  const noneIsSource = decisions.every(({ affectedChecks }) =>
    affectedChecks.every((checkId) => inputContractFor(checkId).readsAnyFile),
  );
  if (failures.length === 0 || !noneIsSource) return { failures };
  return {
    failures,
    exclusion: {
      files: decisions.map(({ path }) => literalPattern(path)),
      checks: [
        ...new Set(decisions.flatMap(({ affectedChecks }) => affectedChecks)),
      ],
      reason: "Git holds only a pointer to this content.",
    },
  };
}

function withVisibleCharacters(name: string): string {
  return [...name]
    .map((character) =>
      UNSAFE_PATH_CHARACTER.test(character)
        ? `<U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}>`
        : character,
    )
    .join("");
}

export function unsupportedNameFailure(name: string): ScanFailureInput {
  const [found, character] = UNSAFE_PATH_CHARACTER.test(name)
    ? ["an invisible character, shown here by its code", "that character"]
    : ["a backslash", "the backslash"];
  return {
    code: "UNSUPPORTED_FILE_NAME",
    message: `Zedbee cannot check ${withVisibleCharacters(name)} because its path contains ${found}.`,
    remediation: `Rename the file or folder without ${character}, stage the change, and try again.`,
  };
}

/**
 * Refuses source files, and changed files the secrets check would read. The name
 * is in the message because a report path cannot hold a backslash.
 */
export function unsupportedNameFailures(
  {
    changeSet,
    policyForFile,
  }: {
    readonly changeSet: ChangeSet;
    readonly policyForFile: FilePolicyResolver;
  },
  { unsupportedSourceNames = [] }: RepositoryInspection,
): readonly ScanFailureInput[] {
  const changed = [...changeSet.files.values()]
    .filter(
      ({ path, status }) =>
        status !== "deleted" &&
        hasUnsupportedName(path) &&
        policyForFile("secrets", path, "target").severity !== "off",
    )
    .map(({ path }) => path);
  const names = [...new Set([...unsupportedSourceNames, ...changed])];
  return names.sort(compareCodeUnits).map(unsupportedNameFailure);
}
