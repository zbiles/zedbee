import { posix } from "node:path";
import { ISSUE_TYPES as KNIP_ISSUE_TYPES } from "../contract/knip-config.js";
import { VIRTUAL_ROOT } from "./virtual-snapshot.js";

const ISSUE_TYPES = new Set<string>(KNIP_ISSUE_TYPES);

function issueFile(issue: Record<string, unknown>): string {
  if (
    typeof issue.filePath !== "string" ||
    !issue.filePath.startsWith(`${VIRTUAL_ROOT}/`)
  )
    throw new TypeError("Knip issue escaped snapshot");
  return posix.relative(VIRTUAL_ROOT, issue.filePath);
}

/**
 * Knip shortens `cloudflare:workers` to `cloudflare` and reports a package
 * missing from package.json. Only the source still shows the full name.
 */
function isRuntimeModule(
  issue: Record<string, unknown>,
  readSource: (path: string) => string,
): boolean {
  const { filePath, symbol, pos } = issue;
  if (
    typeof filePath !== "string" ||
    typeof symbol !== "string" ||
    typeof pos !== "number"
  )
    return false;
  const afterQuote = pos + 1;
  return readSource(filePath).startsWith(`${symbol}:`, afterQuote);
}

function convertIssue(issue: Record<string, unknown>) {
  return {
    name: issue.symbol,
    line: issue.line,
    col: issue.col,
  };
}

function issueEntry(type: string, issue: Record<string, unknown>): unknown {
  if (type !== "duplicates") return convertIssue(issue);
  if (!Array.isArray(issue.symbols))
    throw new TypeError("Invalid Knip duplicate symbols");
  return issue.symbols.map(convertIssue);
}

/** Rows per file, matching the shape of Knip's own JSON reporter. */
export function reportFor(
  result: {
    issues: Record<
      string,
      Record<string, Record<string, Record<string, unknown>>>
    >;
  },
  readSource: (path: string) => string,
) {
  const rows = new Map<string, Record<string, unknown>>();
  for (const [type, files] of Object.entries(result.issues)) {
    if (!ISSUE_TYPES.has(type)) continue;
    for (const issues of Object.values(files))
      for (const issue of Object.values(issues)) {
        if (type === "unlisted" && isRuntimeModule(issue, readSource)) continue;
        const file = issueFile(issue);
        const row = rows.get(file) ?? { file };
        const list = (row[type] ?? []) as unknown[];
        list.push(issueEntry(type, issue));
        row[type] = list;
        rows.set(file, row);
      }
  }
  return { issues: [...rows.values()] };
}
