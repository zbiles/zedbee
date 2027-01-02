const RUNNING_FROM_SOURCE = import.meta.url.endsWith(".ts");

/** Makes `#src` name the source files. Without it, Node uses the built ones. */
export const SOURCE_CONDITION: readonly string[] = RUNNING_FROM_SOURCE
  ? ["--conditions=zedbee-source"]
  : [];

/** What Node needs to run a helper from source. Empty in the built package. */
export const SOURCE_NODE_OPTIONS: readonly string[] = RUNNING_FROM_SOURCE
  ? [...SOURCE_CONDITION, "--import", import.meta.resolve("tsx")]
  : [];
