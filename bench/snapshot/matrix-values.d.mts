export type CacheMode = "off" | "cold" | "warm";
export type ExecutorMode = "local" | "cold-service" | "warm-service";
export type Scenario = "json" | "ts" | "config" | "large";

export const FIXTURE_SIZES: readonly number[];
export const FIXTURE_SCENARIOS: readonly Scenario[];
export const CACHE_MODES: readonly CacheMode[];
export const EXECUTOR_MODES: readonly ExecutorMode[];
export const GATED_SAMPLES: number;
export const GIT_OBJECT_ID: RegExp;
