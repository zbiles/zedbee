import { createHash } from "node:crypto";
import type { SyntaxNode } from "@lezer/common";
import type { LRParser } from "@lezer/lr";

export interface PythonMetric {
  readonly name: string;
  readonly identity: string;
  readonly definitionLine: number;
  readonly definitionColumn: number;
  readonly startLine: number;
  readonly endLine: number;
  readonly score: number;
  readonly hotspotLine: number;
  readonly hotspotCost: number;
}

/** Score parsed Python syntax. The parser is supplied by the verified companion. */
export async function scorePythonReadability(
  source: string,
  parser: LRParser,
): Promise<PythonMetric[]> {
  const tree = parser.parse(source);
  let invalid = false;
  tree.iterate({
    enter(node) {
      if (node.type.isError) invalid = true;
    },
  });
  if (invalid) throw new Error("Python source could not be parsed.");
  const lines = [0];
  for (let i = 0; i < source.length; i++)
    if (source[i] === "\n") lines.push(i + 1);
  const line = (pos: number): number => {
    let lo = 0,
      hi = lines.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (lines[mid]! <= pos) lo = mid;
      else hi = mid;
    }
    return lo + 1;
  };
  const result: PythonMetric[] = [];
  type Frame = {
    identity: string;
    name: string;
    definitionLine: number;
    definitionColumn: number;
    startLine: number;
    endLine: number;
    score: number;
    hotspotLine: number;
    hotspotCost: number;
  };
  const identities = new Map<string, number>();
  const visit = (
    node: SyntaxNode,
    frame: Frame | undefined,
    depth: number,
    parentOp?: string,
    scope = "",
  ): void => {
    if (node.name === "ClassDefinition") {
      const name = node.getChild("VariableName");
      const nextScope = `${scope}${name ? source.slice(name.from, name.to) : "<class>"}.`;
      for (let child = node.firstChild; child; child = child.nextSibling)
        visit(child, frame, depth, undefined, nextScope);
      return;
    }
    if (
      node.name === "FunctionDefinition" ||
      node.name === "LambdaExpression"
    ) {
      const nameNode =
        node.name === "FunctionDefinition"
          ? node.getChild("VariableName")
          : null;
      const name = nameNode
        ? source.slice(nameNode.from, nameNode.to)
        : "<lambda>";
      let role = "";
      const decorated =
        node.parent?.name === "DecoratedStatement" ? node.parent : null;
      if (decorated) {
        const decorators = decorated
          .getChildren("Decorator")
          .map((d) => source.slice(d.from, d.to).replace(/\s+/gu, ""));
        if (decorators.some((d) => d.endsWith(".setter"))) role = ":setter";
        else if (decorators.some((d) => d.endsWith(".deleter")))
          role = ":deleter";
        else if (decorators.includes("@property")) role = ":property";
        else if (decorators.some((d) => /(?:@|\.)overload$/u.test(d))) {
          const params = node.getChild("ParamList");
          const signature = params
            ? source.slice(params.from, params.to).replace(/\s+/gu, "")
            : "";
          role =
            ":overload:" +
            createHash("sha256").update(signature).digest("hex").slice(0, 12);
        }
      }
      if (!nameNode && node.parent?.name === "AssignStatement") {
        const target = node.parent.getChild("VariableName");
        if (target) role = ":" + source.slice(target.from, target.to);
      }
      const key = scope + name + role;
      const ordinal = (identities.get(key) ?? 0) + 1;
      identities.set(key, ordinal);
      const identity = `${key}#${ordinal}`;
      const definitionPos = nameNode?.from ?? node.from;
      const definitionLine = line(definitionPos);
      const definitionColumn =
        Array.from(source.slice(lines[definitionLine - 1], definitionPos))
          .length + 1;
      const next: Frame = {
        identity,
        name,
        definitionLine,
        definitionColumn,
        startLine: line(node.from),
        endLine: line(Math.max(node.from, node.to - 1)),
        score: 0,
        hotspotLine: 0,
        hotspotCost: 0,
      };
      result.push(next);
      for (let child = node.firstChild; child; child = child.nextSibling)
        visit(child, next, 0, undefined, identity + ".");
      return;
    }
    const add = (pos: number, cost: number) => {
      if (!frame) return;
      frame.score += cost;
      if (cost > frame.hotspotCost) {
        frame.hotspotCost = cost;
        frame.hotspotLine = line(pos);
      }
    };
    const decision = new Set([
      "IfStatement",
      "ForStatement",
      "WhileStatement",
      "MatchStatement",
      "ConditionalExpression",
    ]);
    if (decision.has(node.name)) add(node.from, 1 + depth);
    let op: string | undefined;
    if (node.name === "BinaryExpression") {
      for (let c = node.firstChild; c; c = c.nextSibling)
        if (c.name === "and" || c.name === "or") op = c.name;
      if (op && op !== parentOp) add(node.from, 1);
    }
    let branchDepth = depth;
    let comprehensionDepth = depth;
    const comprehension = node.name.endsWith("ComprehensionExpression");
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (node.name === "IfStatement" && child.name === "elif")
        add(child.from, 1 + depth);
      if (node.name === "TryStatement" && child.name === "except") {
        add(child.from, 1 + depth);
        branchDepth = depth + 1;
      }
      if (
        node.name === "TryStatement" &&
        (child.name === "else" || child.name === "finally")
      )
        branchDepth = depth;
      if (comprehension && (child.name === "for" || child.name === "if")) {
        add(child.from, 1 + comprehensionDepth);
        comprehensionDepth++;
      }
      const nested =
        (child.name === "Body" ||
          (child.name === "MatchBody" && node.name === "MatchStatement")) &&
        decision.has(node.name)
          ? depth + 1
          : child.name === "Body" && node.name === "TryStatement"
            ? branchDepth
            : decision.has(node.name) &&
                child.name !== "Body" &&
                node.name === "ConditionalExpression"
              ? depth + 1
              : depth;
      visit(child, frame, nested, op, scope);
    }
  };
  visit(tree.topNode, undefined, 0);
  return result;
}
