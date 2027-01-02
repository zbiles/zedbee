export type InitHookChoice =
  | "auto"
  | "tracked"
  | "repository"
  | "husky"
  | "lefthook"
  | "simple-git-hooks"
  | "custom"
  | "raw"
  | "none";

export type ResolvedHookChoice = Exclude<
  InitHookChoice,
  "auto" | "tracked" | "repository"
>;

export interface InitHookActivation {
  readonly status: "active" | "pending" | "not-requested";
  readonly message: string;
  readonly interactiveMessage?: string;
  readonly remediation?: string;
  readonly runtimeTracking?: "ordinary" | "partial" | "tracked";
  readonly worktreeSupport?: boolean;
  readonly notices?: readonly string[];
  readonly staging?: string;
  readonly stagingDetails?: Readonly<{
    intro: string;
    commands: readonly string[];
    prepareScript: boolean;
    /** How hooks turn on in a teammate's checkout. */
    teammates?: string;
  }>;
}
