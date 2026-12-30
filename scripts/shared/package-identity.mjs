/** Facts about the published package that several tools check. */
export const PACKAGE_NAME = "zedbee";
export const PACKAGE_LICENSE = "PolyForm-Small-Business-1.0.0";
export const NPM_REGISTRY = "https://registry.npmjs.org";
/** Where a consumer project finds the installed package. */
export const INSTALLED_PACKAGE = `node_modules/${PACKAGE_NAME}`;

export function packageArchiveName(version) {
  return `${PACKAGE_NAME}-${version}.tgz`;
}
