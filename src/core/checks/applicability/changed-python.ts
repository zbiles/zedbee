import type { InspectionContext } from "../contract/adapter.js";

/** True when all selected endpoints are Python and at least one target remains. */
export function hasOnlyChangedPythonFiles(context: InspectionContext): boolean {
  const files = [...context.changeSet.files.values()];
  return (
    files.some(({ status }) => status !== "deleted") &&
    files.every(
      ({ path, previousPath }) =>
        /\.pyi?$/iu.test(path) &&
        (previousPath === undefined || /\.pyi?$/iu.test(previousPath)),
    )
  );
}

export const PYTHON_SOURCE_SKIP_REASON =
  "The JavaScript/TypeScript check does not analyze Python files";
