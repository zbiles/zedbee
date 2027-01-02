import type { InitFileChange } from "#src/shared/file-change.js";
import type { ScanHookName } from "#src/features/hooks/contract/scan-hook-names.js";
import type {
  InitHookActivation,
  ResolvedHookChoice,
} from "#src/features/hooks/contract/types.js";

export interface DetectedHookIntegration {
  readonly hook: ResolvedHookChoice;
  readonly change?: InitFileChange;
  readonly activation: InitHookActivation;
  readonly changes?: readonly InitFileChange[];
  readonly hooksPathChange?: Readonly<{
    before: string | null;
    after: ".husky/_";
  }>;
}

export type HookCommands = Readonly<Record<ScanHookName, string>>;

/** What a repository declares, read once and shared by every manager. */
interface HookProject {
  readonly root: string;
  readonly manifest: Record<string, unknown> | undefined;
  readonly dependencies: ReadonlySet<string>;
}

/** One way a repository can run its Git hooks. */
export interface HookIntegration {
  /** Whether the repository already runs its hooks this way. */
  detects(project: HookProject): Promise<boolean>;
  /** Proposes the edits that make those hooks run Zedbee. */
  integrate(
    repositoryRoot: string,
    commands: HookCommands,
  ): Promise<DetectedHookIntegration>;
}

export function activeDirectly(hook: ResolvedHookChoice): InitHookActivation {
  return Object.freeze({
    status: "active",
    message: `The proposed ${hook} pre-commit and pre-merge-commit hooks invoke Zedbee.`,
  });
}
