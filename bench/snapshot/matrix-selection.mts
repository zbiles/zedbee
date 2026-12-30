import {
  CACHE_MODES,
  type CacheMode,
  EXECUTOR_MODES,
  type ExecutorMode,
  FIXTURE_SCENARIOS,
  FIXTURE_SIZES,
} from "./matrix-values.mjs";

const PREPARATION = "preparation";

export interface MatrixSelection {
  size: string;
  scenario: string;
  /** Absent when the cell measures preparation alone. */
  cli?: { cache: CacheMode; executor: ExecutorMode } | undefined;
  /** False for the primary gate, which the job runs when no mode is named. */
  matrix: boolean;
}

/** Read the cell a CI job selects through SNAPSHOT_MATRIX_* variables. */
export function readMatrixSelection(env: NodeJS.ProcessEnv): MatrixSelection {
  const mode = env.SNAPSHOT_MATRIX_MODE;
  const size = env.SNAPSHOT_MATRIX_SIZE ?? "4000";
  const scenario = env.SNAPSHOT_MATRIX_SCENARIO ?? "json";
  const cli = CACHE_MODES.flatMap((cache) =>
    EXECUTOR_MODES.map((executor) => ({ cache, executor })),
  ).find(({ cache, executor }) => mode === `${cache}-${executor}`);
  if (
    (mode !== undefined && mode !== PREPARATION && !cli) ||
    !FIXTURE_SIZES.map(String).includes(size) ||
    !FIXTURE_SCENARIOS.some((known) => known === scenario)
  )
    throw new Error("Invalid matrix selection");
  return { size, scenario, cli, matrix: mode !== undefined };
}
