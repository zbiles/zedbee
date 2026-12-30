/**
 * Import a TypeScript benchmark module by its real path. Node runs these files
 * directly and needs the .mts name, which TypeScript refuses in an import
 * statement, so each caller names the type and the file separately.
 */
export function loadModule(moduleUrl, path) {
  return import(new URL(path, moduleUrl).href);
}
