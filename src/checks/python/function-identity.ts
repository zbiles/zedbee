import { createHash } from "node:crypto";
import type { SyntaxNode } from "@lezer/common";

/** Tells apart definitions that share a name: accessors and overloads. */
function decoratorRole(node: SyntaxNode, source: string): string {
  const decorated =
    node.parent?.name === "DecoratedStatement" ? node.parent : null;
  if (!decorated) return "";
  const decorators = decorated
    .getChildren("Decorator")
    .map((d) => source.slice(d.from, d.to).replace(/\s+/gu, ""));
  if (decorators.some((d) => d.endsWith(".setter"))) return ":setter";
  if (decorators.some((d) => d.endsWith(".deleter"))) return ":deleter";
  if (decorators.includes("@property")) return ":property";
  if (!decorators.some((d) => /(?:@|\.)overload$/u.test(d))) return "";
  const params = node.getChild("ParamList");
  const signature = params
    ? source.slice(params.from, params.to).replace(/\s+/gu, "")
    : "";
  return (
    ":overload:" +
    createHash("sha256").update(signature).digest("hex").slice(0, 12)
  );
}

function assignedName(node: SyntaxNode, source: string): string | undefined {
  if (node.parent?.name !== "AssignStatement") return undefined;
  const target = node.parent.getChild("VariableName");
  return target ? source.slice(target.from, target.to) : undefined;
}

export interface FunctionIdentity {
  readonly name: string;
  readonly identity: string;
  /** Where the definition is reported: its name, or the lambda itself. */
  readonly definitionPos: number;
}

/** Names functions and lambdas stably enough to match them across snapshots. */
export class FunctionIdentities {
  readonly #ordinals = new Map<string, number>();

  constructor(private readonly source: string) {}

  identify(node: SyntaxNode, scope: string): FunctionIdentity {
    const nameNode =
      node.name === "FunctionDefinition" ? node.getChild("VariableName") : null;
    const name = nameNode
      ? this.source.slice(nameNode.from, nameNode.to)
      : "<lambda>";
    let role = decoratorRole(node, this.source);
    if (!nameNode) {
      const assigned = assignedName(node, this.source);
      if (assigned !== undefined) role = ":" + assigned;
    }
    const key = scope + name + role;
    const ordinal = (this.#ordinals.get(key) ?? 0) + 1;
    this.#ordinals.set(key, ordinal);
    return {
      name,
      identity: `${key}#${ordinal}`,
      definitionPos: nameNode?.from ?? node.from,
    };
  }
}
