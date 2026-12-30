import type { SyntaxNode, Tree } from "@lezer/common";
import type { LRParser } from "@lezer/lr";
import { FunctionIdentities } from "./function-identity.js";
import { SourceLines } from "./source-lines.js";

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

type Frame = { -readonly [Key in keyof PythonMetric]: PythonMetric[Key] };

const decisions = new Set([
  "IfStatement",
  "ForStatement",
  "WhileStatement",
  "MatchStatement",
  "ConditionalExpression",
]);

function booleanOperator(node: SyntaxNode): string | undefined {
  let op: string | undefined;
  if (node.name === "BinaryExpression")
    for (let c = node.firstChild; c; c = c.nextSibling)
      if (c.name === "and" || c.name === "or") op = c.name;
  return op;
}

/** How deeply a child nests, given its parent's own and `try` branch depth. */
function childDepth(
  node: SyntaxNode,
  child: SyntaxNode,
  depth: number,
  branchDepth: number,
): number {
  if (child.name === "Body") {
    if (decisions.has(node.name)) return depth + 1;
    return node.name === "TryStatement" ? branchDepth : depth;
  }
  if (child.name === "MatchBody" && node.name === "MatchStatement")
    return depth + 1;
  return node.name === "ConditionalExpression" ? depth + 1 : depth;
}

/** Walks one syntax tree, charging each decision to its enclosing function. */
class ReadabilityScorer {
  readonly metrics: Frame[] = [];
  readonly #identities: FunctionIdentities;
  readonly #lines: SourceLines;

  constructor(private readonly source: string) {
    this.#identities = new FunctionIdentities(source);
    this.#lines = new SourceLines(source);
  }

  visit(
    node: SyntaxNode,
    frame: Frame | undefined,
    depth: number,
    parentOp?: string,
    scope = "",
  ): void {
    if (node.name === "ClassDefinition")
      this.#visitClass(node, frame, depth, scope);
    else if (
      node.name === "FunctionDefinition" ||
      node.name === "LambdaExpression"
    )
      this.#visitFunction(node, scope);
    else {
      if (decisions.has(node.name)) this.#add(frame, node.from, 1 + depth);
      const op = booleanOperator(node);
      if (op && op !== parentOp) this.#add(frame, node.from, 1);
      this.#visitChildren(node, frame, depth, op, scope);
    }
  }

  #visitClass(
    node: SyntaxNode,
    frame: Frame | undefined,
    depth: number,
    scope: string,
  ): void {
    const name = node.getChild("VariableName");
    const nextScope = `${scope}${name ? this.source.slice(name.from, name.to) : "<class>"}.`;
    for (let child = node.firstChild; child; child = child.nextSibling)
      this.visit(child, frame, depth, undefined, nextScope);
  }

  #visitFunction(node: SyntaxNode, scope: string): void {
    const { name, identity, definitionPos } = this.#identities.identify(
      node,
      scope,
    );
    const frame: Frame = {
      identity,
      name,
      definitionLine: this.#lines.lineAt(definitionPos),
      definitionColumn: this.#lines.columnAt(definitionPos),
      startLine: this.#lines.lineAt(node.from),
      endLine: this.#lines.lineAt(Math.max(node.from, node.to - 1)),
      score: 0,
      hotspotLine: 0,
      hotspotCost: 0,
    };
    this.metrics.push(frame);
    for (let child = node.firstChild; child; child = child.nextSibling)
      this.visit(child, frame, 0, undefined, identity + ".");
  }

  #visitChildren(
    node: SyntaxNode,
    frame: Frame | undefined,
    depth: number,
    op: string | undefined,
    scope: string,
  ): void {
    let branchDepth = depth;
    let comprehensionDepth = depth;
    const isIf = node.name === "IfStatement";
    const isTry = node.name === "TryStatement";
    const isComprehension = node.name.endsWith("ComprehensionExpression");
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (isIf && child.name === "elif")
        this.#add(frame, child.from, 1 + depth);
      if (isTry && child.name === "except") {
        this.#add(frame, child.from, 1 + depth);
        branchDepth = depth + 1;
      }
      if (isTry && (child.name === "else" || child.name === "finally"))
        branchDepth = depth;
      if (isComprehension && (child.name === "for" || child.name === "if")) {
        this.#add(frame, child.from, 1 + comprehensionDepth);
        comprehensionDepth++;
      }
      const nested = childDepth(node, child, depth, branchDepth);
      this.visit(child, frame, nested, op, scope);
    }
  }

  #add(frame: Frame | undefined, pos: number, cost: number): void {
    if (!frame) return;
    frame.score += cost;
    if (cost > frame.hotspotCost) {
      frame.hotspotCost = cost;
      frame.hotspotLine = this.#lines.lineAt(pos);
    }
  }
}

function hasSyntaxError(tree: Tree): boolean {
  let invalid = false;
  tree.iterate({
    enter(node) {
      if (node.type.isError) invalid = true;
    },
  });
  return invalid;
}

/** Score parsed Python syntax. The parser is supplied by the verified companion. */
export async function scorePythonReadability(
  source: string,
  parser: LRParser,
): Promise<PythonMetric[]> {
  const tree = parser.parse(source);
  if (hasSyntaxError(tree))
    throw new Error("Python source could not be parsed.");
  const scorer = new ReadabilityScorer(source);
  scorer.visit(tree.topNode, undefined, 0);
  return scorer.metrics;
}
