import { isAbsolute, relative, sep } from "node:path";

/** True when target is root itself or somewhere below it. */
export function isContainedPath(root, target) {
  const fromRoot = relative(root, target);
  return (
    fromRoot !== ".." &&
    !fromRoot.startsWith(`..${sep}`) &&
    !isAbsolute(fromRoot)
  );
}
