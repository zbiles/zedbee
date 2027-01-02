/** The package an import specifier names; undefined for paths and odd names. */
export function packageName(specifier: string): string | undefined {
  if (specifier.startsWith(".")) return undefined;
  return /^((?:@[a-z0-9._-]+\/)?[a-z0-9._-]+)(?:\/.+)?$/iu.exec(specifier)?.[1];
}

/** Where DefinitelyTyped publishes the package's types. */
export function typesPackageName(name: string): string {
  return `@types/${name.startsWith("@") ? name.slice(1).replace("/", "__") : name}`;
}
