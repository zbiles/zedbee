import type ts from "typescript";

/** Every file the compiler loaded for a program and the projects it references. */
export function loadedPaths(result: {
  readonly programs: readonly ts.Program[];
}): string[] {
  const files = result.programs.flatMap((program) => program.getSourceFiles());
  return [...new Set(files.map(({ fileName }) => fileName))];
}
