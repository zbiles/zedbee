import { posix } from "node:path";
import type { WorkspaceInspection } from "../../../core/project/types.js";
import { unsupportedEntrypoint } from "./entrypoint-error.js";
import { workspacePrefix } from "../../../core/checks/project/vite-inputs.js";

/**
 * The repository path a module script URL names. Undefined when it is remote,
 * or loads something other than JavaScript and explicit entries replace it.
 */
export function moduleSourcePath(
  html: string,
  src: string,
  workspace: WorkspaceInspection,
  explicitSources: boolean,
): string | undefined {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(src)) return undefined;
  const [urlPath, query] = src.split("#", 1)[0]!.split("?", 2);
  if (
    query !== undefined &&
    [...new URLSearchParams(query).keys()].some((key) =>
      ["raw", "url", "worker", "sharedworker", "inline"].includes(key),
    )
  ) {
    if (explicitSources) return undefined;
    unsupportedEntrypoint(
      html,
      "module URL changes JavaScript loading semantics",
    );
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath!);
  } catch {
    return unsupportedEntrypoint(
      html,
      "module URL has invalid percent encoding",
    );
  }
  if (
    !decoded ||
    /[\\\p{Cc}]/u.test(decoded) ||
    decoded.startsWith("//") ||
    (decoded.split("/").includes("..") &&
      (decoded.startsWith("/") || /%2e/iu.test(urlPath!)))
  )
    unsupportedEntrypoint(html, "module URL escapes its workspace");
  return posix.normalize(
    decoded.startsWith("/")
      ? `${workspacePrefix(workspace)}${decoded.slice(1)}`
      : posix.join(posix.dirname(html), decoded),
  );
}
