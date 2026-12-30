export interface ImportClause {
  readonly namespace: string | undefined;
  readonly defaultImport: string | undefined;
  readonly specifiers: readonly {
    readonly imported: string;
    readonly local: string;
  }[];
}

export function parseImportClause(text: string): ImportClause {
  const namespace = text.match(
    /import\s+\*\s+as\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)/u,
  )?.[1];
  const defaultImport = text.match(
    /import\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)\s*(?:,|from)/u,
  )?.[1];
  const specifiers: { imported: string; local: string }[] = [];
  for (const specifier of text.match(/\{([^}]*)\}/u)?.[1]?.split(",") ?? []) {
    const match = specifier
      .trim()
      .match(
        /^([\p{ID_Start}_$][\p{ID_Continue}$]*)(?:\s+as\s+([\p{ID_Start}_$][\p{ID_Continue}$]*))?$/u,
      );
    if (match?.[1] !== undefined)
      specifiers.push({ imported: match[1], local: match[2] ?? match[1] });
  }
  return { namespace, defaultImport, specifiers };
}

export function importLocalNames(text: string): ReadonlySet<string> {
  const { namespace, defaultImport, specifiers } = parseImportClause(text);
  const locals = new Set<string>();
  if (namespace !== undefined) locals.add(namespace);
  if (defaultImport !== undefined) locals.add(defaultImport);
  for (const { local } of specifiers) locals.add(local);
  return locals;
}
