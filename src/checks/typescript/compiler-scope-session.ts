import type * as Typescript from "typescript";
import type { InspectionContext } from "../contract/adapter.js";
import type { CapturedDependencies } from "../cache/captured-dependencies.js";
import type { classifyCompilerChanges } from "../compiler/change-inputs.js";
import type { Witness } from "./compiler-scope-witnesses.js";

export interface WorkspaceIndependenceProof {
  readonly independent: boolean;
  readonly reason:
    "disjoint-inputs" | "changed-input" | "dependency" | "unknown" | "limit";
}

export class ProofLimit extends Error {}

export const unknown: WorkspaceIndependenceProof = {
  independent: false,
  reason: "unknown",
};

export type CompilerChangeInputs = Awaited<
  ReturnType<typeof classifyCompilerChanges>
>;

/** One proof attempt. Both snapshot sides share its budget and witnesses. */
export interface ProofSession {
  readonly context: InspectionContext;
  readonly changes: CompilerChangeInputs;
  readonly separateInstall: boolean;
  readonly changedPaths: readonly string[];
  readonly dependencies: CapturedDependencies;
  /** Runs a dependency probe, throwing if the capture is incomplete. */
  readonly captured: <T>(operation: () => T) => T;
  readonly witnesses: Witness[];
  /** Counts graph work, throwing `ProofLimit` once the budget is spent. */
  readonly charge: (count?: number) => void;
  readonly librarySeen: Set<string>;
  readonly ts: typeof Typescript;
}

export function isPackageSpecifier(specifier: string): boolean {
  return (
    /^(?:@[\w.-]+\/)?[\w-][\w./-]*$/u.test(specifier) &&
    specifier.split("/").every((part) => part && part !== "." && part !== "..")
  );
}
