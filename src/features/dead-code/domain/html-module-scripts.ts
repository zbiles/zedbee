import { LIMITS } from "../../../shared/settings/limits.js";
import { unsupportedEntrypoint } from "./entrypoint-error.js";

interface HtmlNode {
  kind?: string;
  name?: string;
  value?: string;
  attrs?: readonly (HtmlNode & {
    valueTokens?: readonly { parts: readonly string[] }[];
  })[];
  children?: readonly HtmlNode[];
}

function attribute(node: HtmlNode, name: string): string | undefined {
  const attr = node.attrs?.find((a) => a.name?.toLowerCase() === name);
  return (
    attr?.valueTokens?.map((token) => token.parts[0] ?? "").join("") ??
    attr?.value
  );
}

async function parseHtml(text: string, path: string): Promise<HtmlNode> {
  if (Buffer.byteLength(text) > LIMITS.deadCode.htmlBytes)
    unsupportedEntrypoint(path, "HTML exceeds the 256 KiB parser budget");
  try {
    const { parsers } = await import("prettier/plugins/html");
    return (await parsers.html.parse(
      text,
      {} as Parameters<typeof parsers.html.parse>[1],
    )) as HtmlNode;
  } catch {
    return unsupportedEntrypoint(
      path,
      "HTML is malformed or exceeds parser limits",
    );
  }
}

/** The src of one module script, or undefined when explicit entries skip it. */
function moduleScriptSource(
  node: HtmlNode,
  path: string,
  explicitSources: boolean,
): string | undefined {
  if (attribute(node, "vite-ignore") !== undefined) {
    if (explicitSources) return undefined;
    unsupportedEntrypoint(
      path,
      "vite-ignore modules require explicit source entries",
    );
  }
  const src = attribute(node, "src")?.trim();
  if (!src) {
    if (explicitSources) return undefined;
    unsupportedEntrypoint(
      path,
      "inline or empty module scripts require explicit source entries",
    );
  }
  return src;
}

/** What the walk does after one node: descend into it, skip it, or stop. */
function visitHtmlNode(
  node: HtmlNode,
  path: string,
  explicitSources: boolean,
  sources: string[],
): "descend" | "skip" | "stop" {
  const name = node.name?.toLowerCase();
  if (name === "template" || name === "noscript") return "skip";
  if (name === "base" && attribute(node, "href") !== undefined) {
    if (explicitSources) return "stop";
    unsupportedEntrypoint(
      path,
      "HTML base URLs require explicit source entries",
    );
  }
  if (name !== "script" || attribute(node, "type") !== "module")
    return "descend";
  const src = moduleScriptSource(node, path, explicitSources);
  if (src === undefined) return "skip";
  sources.push(src);
  return "descend";
}

/** The `src` of every module script an HTML entry would load, in walk order. */
export async function htmlModuleSources(
  text: string,
  path: string,
  explicitSources: boolean,
): Promise<readonly string[]> {
  const pending: HtmlNode[] = [await parseHtml(text, path)];
  const sources: string[] = [];
  let count = 0;
  while (pending.length) {
    const node = pending.pop()!;
    if (++count > LIMITS.deadCode.syntaxNodes)
      unsupportedEntrypoint(path, "HTML exceeds the node budget");
    const step = visitHtmlNode(node, path, explicitSources, sources);
    if (step === "stop") return [];
    if (step === "descend") pending.push(...(node.children ?? []));
  }
  return sources;
}
