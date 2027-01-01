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

/** Where a published file, or the source it is built from, may be. */
function sourcePlaces(path: string): readonly string[] {
  return [
    path,
    path.replace(OUTPUT_FOLDER, "$1src/"),
    // Output that keeps the `src` folder, or a project without one.
    path.replace(OUTPUT_FOLDER, "$1"),
  ];
}

/**
 * The source file a manifest's path stands for: the file itself, or the one it
 * is built from, since build output is rarely committed.
 */
export function publishedSource(
  path: string,
  sourceFiles: ReadonlySet<string>,
): string | undefined {
  const places = sourcePlaces(path);
  const candidates = places.flatMap((place) => {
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

const SOURCE_EXTENSION = /\.[cm]?[jt]sx?$/iu;

/** What `*` could be for a published path to come from this file. */
function wildcardCaptures(place: string, file: string): readonly string[] {
  const [before = "", after = ""] = place.split("*");
  const ending = after.replace(SOURCE_EXTENSION, "");
  const stem = file.replace(SOURCE_EXTENSION, "");
  if (
    stem.length <= before.length + ending.length ||
    !stem.startsWith(before) ||
    !stem.endsWith(ending)
  )
    return [];
  const name = stem.slice(before.length, stem.length - ending.length);
  // A bare `*` leaves the extension to the import, which names built files.
  return after === ""
    ? [name, `${name}.js`, file.slice(before.length)]
    : [name];
}

/** What `*` can stand for in a published path, with the source each gives. */
export function publishedSources(
  pattern: string,
  sourceFiles: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  const captures = sourcePlaces(pattern).flatMap((place) =>
    [...sourceFiles].flatMap((file) => wildcardCaptures(place, file)),
  );
  const found = new Map<string, string>();
  for (const capture of new Set(captures)) {
    const source = publishedSource(
      pattern.replace("*", () => capture),
      sourceFiles,
    );
    if (source !== undefined) found.set(capture, source);
  }
  return found;
}
