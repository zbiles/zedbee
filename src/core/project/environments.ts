import { MANAGED_TYPESCRIPT_PATH } from "./source-paths.js";
import type { Environment } from "./types.js";
import type { DiscoveredWorkspace } from "./workspaces.js";

const ENVIRONMENT_ORDER: readonly Environment[] = [
  "javascript",
  "typescript",
  "react",
  "react-dom",
  "ink",
  "next",
  "remix",
  "vitest",
  "jest",
  "testing-library",
];

export function inferEnvironments(
  workspace: DiscoveredWorkspace,
  sourceFiles: readonly string[],
  tsconfigPaths: readonly string[],
): readonly Environment[] {
  const dependencies = workspace.manifest.dependencyNames;
  const environments = new Set<Environment>(["javascript"]);
  const hasTypeScriptSource = sourceFiles.some((path) =>
    MANAGED_TYPESCRIPT_PATH.test(path),
  );
  if (
    dependencies.has("typescript") ||
    hasTypeScriptSource ||
    tsconfigPaths.length > 0
  ) {
    environments.add("typescript");
  }

  const hasNext = dependencies.has("next");
  const hasRemix =
    dependencies.has("remix") || dependencies.has("@remix-run/react");
  if (dependencies.has("react") || hasNext || hasRemix) {
    environments.add("react");
  }
  if (dependencies.has("react-dom") || hasNext || hasRemix) {
    environments.add("react-dom");
  }
  if (dependencies.has("ink")) {
    environments.add("ink");
  }
  if (hasNext) {
    environments.add("next");
  }
  if (hasRemix) {
    environments.add("remix");
  }
  if (dependencies.has("vitest")) {
    environments.add("vitest");
  }
  if (dependencies.has("jest")) {
    environments.add("jest");
  }
  if ([...dependencies].some((name) => name.startsWith("@testing-library/"))) {
    environments.add("testing-library");
  }
  return ENVIRONMENT_ORDER.filter((environment) =>
    environments.has(environment),
  );
}
