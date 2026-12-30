/** Every value the snapshot benchmark, its CI job, and its gates accept. */
export const FIXTURE_SIZES = Object.freeze([100, 4000, 20000]);
export const FIXTURE_SCENARIOS = Object.freeze([
  "json",
  "ts",
  "config",
  "large",
]);
export const CACHE_MODES = Object.freeze(["off", "cold", "warm"]);
export const EXECUTOR_MODES = Object.freeze([
  "local",
  "cold-service",
  "warm-service",
]);
/** Paired samples of each build that a gate needs as evidence. */
export const GATED_SAMPLES = 15;
/** A Git commit or tree name, in either hash format. */
export const GIT_OBJECT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
