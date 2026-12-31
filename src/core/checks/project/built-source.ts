const SOURCE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
] as const;
const BUILT_EXTENSION = /(?:\.d\.[cm]?ts|\.[cm]?js|\.jsx)$/iu;
/** A usual output folder, and the module format some builds put below it. */
const OUTPUT_FOLDER =
  /(^|\/)(?:dist|build|lib|out)\/(?:(?:esm|cjs|es|types)\/)?/u;

/**
 * The source file a manifest's path stands for: the file itself, or the one it
 * is built from, since build output is rarely committed.
 */
export function publishedSource(
  path: string,
  sourceFiles: ReadonlySet<string>,
): string | undefined {
  const places = new Set([
    path,
    path.replace(OUTPUT_FOLDER, "$1src/"),
    // Output that keeps the `src` folder, or a project without one.
    path.replace(OUTPUT_FOLDER, "$1"),
  ]);
  const candidates = [...places].flatMap((place) => {
    const stem = place.replace(BUILT_EXTENSION, "");
    return SOURCE_EXTENSIONS.flatMap((extension) => [
      `${stem}${extension}`,
      `${place}/index${extension}`,
    ]);
  });
  return [...places, ...candidates].find((candidate) =>
    sourceFiles.has(candidate),
  );
}
