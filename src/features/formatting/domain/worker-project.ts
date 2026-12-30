export type PrettierModule = typeof import("prettier");

/** The project one worker serves, fixed when its owner initializes it. */
export interface WorkerProject {
  readonly treeRoot: string;
  readonly projectRoot: string;
  readonly prettier: PrettierModule;
  readonly capturedImportSources: boolean;
}

/** Carries a structured formatter failure out of the request handlers. */
export class WorkerConfigError extends Error {
  constructor(
    readonly code: "PROJECT_PRETTIER_CONFIG_INVALID",
    message: string,
  ) {
    super(message);
    this.name = "WorkerConfigError";
  }
}
