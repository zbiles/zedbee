import type { formatWorkingSource } from "../../../checks/prettier/fix-provider.js";
import type { AnalyzerExecutor } from "../../../checks/runner/executor-types.js";
import type { ApplyFixProgress } from "./apply-progress.js";
import type { ProjectFixFormattingOwner } from "./project-formatting.js";
import type { PreparedFixPlan } from "../contract/types.js";
import type {
  WriteWorkingFileRequest,
  observeWorkingFile,
} from "../data/write-working-file.js";

export interface ApplyFixPlanDependencies {
  readonly executor?: AnalyzerExecutor;
  readonly signal?: AbortSignal;
  /**
   * Parent-owned invocation-only consent for project Prettier, carried in
   * memory from the fix command; it is never serialized into the plan.
   */
  readonly projectPrettierTrust?: boolean;
  observeWorkingFile?: typeof observeWorkingFile;
  writeWorkingFile?(request: WriteWorkingFileRequest): Promise<void>;
  formatWorkingSource?: typeof formatWorkingSource;
}

export interface ApplyContext {
  readonly plan: PreparedFixPlan;
  readonly dependencies: ApplyFixPlanDependencies;
  readonly formatting: ProjectFixFormattingOwner;
  readonly progress: ApplyFixProgress;
  readonly observe: typeof observeWorkingFile;
  readonly write: (request: WriteWorkingFileRequest) => Promise<void>;
  readonly format: typeof formatWorkingSource;
}
