/** The package an import specifier names; undefined for paths and odd names. */
export function packageName(specifier: string): string | undefined {
  if (
    !/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+(?:\/[a-z0-9._/-]+)?$/iu.test(
      specifier,
    ) ||
    specifier.startsWith(".")
  )
    return undefined;
  return specifier.startsWith("@")
    ? specifier.split("/").slice(0, 2).join("/")
    : specifier.split("/")[0];
}
