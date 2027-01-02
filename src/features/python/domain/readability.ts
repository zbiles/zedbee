import type { SyntaxNode, Tree } from "@lezer/common";
import type { LRParser } from "@lezer/lr";
import { familiarSyntax } from "./familiar-syntax.js";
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

/** `any(x for x in y)` has no node of its own inside the call's brackets. */
function isComprehensionClause(node: SyntaxNode, child: SyntaxNode): boolean {
  return (
    (child.name === "for" || child.name === "if") &&
    (node.name === "ArgList" || node.name.endsWith("ComprehensionExpression"))
  );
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

/** Where the walk is: the function being scored, and the syntax around it. */
interface Surroundings {
  readonly frame: Frame | undefined;
  readonly depth: number;
  /** Boolean operator of the parent, whose repeats cost nothing. */
  readonly operator: string | undefined;
  readonly scope: string;
}

const TOP_LEVEL: Surroundings = {
  frame: undefined,
  depth: 0,
  operator: undefined,
  scope: "",
};

/** Walks one syntax tree, charging each decision to its enclosing function. */
class ReadabilityScorer {
  readonly metrics: Frame[] = [];
  readonly #identities: FunctionIdentities;
  readonly #lines: SourceLines;

  constructor(
    private readonly source: string,
    /** The same length as `source`, with no comment between statements. */
    private readonly parsed: string,
  ) {
    this.#identities = new FunctionIdentities(source);
    this.#lines = new SourceLines(source);
  }

  visit(node: SyntaxNode, around: Surroundings = TOP_LEVEL): void {
    const { frame, depth, scope } = around;
    if (node.name === "ClassDefinition") this.#visitClass(node, around);
    else if (
      node.name === "FunctionDefinition" ||
      node.name === "LambdaExpression"
    )
      this.#visitFunction(node, scope);
    else {
      if (decisions.has(node.name)) this.#add(frame, node.from, 1 + depth);
      const op = booleanOperator(node);
      if (op && op !== around.operator) this.#add(frame, node.from, 1);
      // The parser reads `not a or b` as `not (a or b)`, without the brackets.
      const operator = node.name === "UnaryExpression" ? around.operator : op;
      this.#visitChildren(node, { ...around, operator });
    }
  }

  #visitClass(node: SyntaxNode, around: Surroundings): void {
    const name = node.getChild("VariableName");
    const scope = `${around.scope}${name ? this.source.slice(name.from, name.to) : "<class>"}.`;
    for (let child = node.firstChild; child; child = child.nextSibling)
      this.visit(child, { ...around, operator: undefined, scope });
  }

  #visitFunction(node: SyntaxNode, scope: string): void {
    const { name, identity, definitionPos } = this.#identities.identify(
      node,
      scope,
    );
    const code = this.parsed.slice(node.from, node.to);
    const frame: Frame = {
      identity,
      name,
      definitionLine: this.#lines.lineAt(definitionPos),
      definitionColumn: this.#lines.columnAt(definitionPos),
      startLine: this.#lines.lineAt(node.from),
      endLine: this.#lines.lineAt(node.from + code.trimEnd().length - 1),
      score: 0,
      hotspotLine: 0,
      hotspotCost: 0,
    };
    this.metrics.push(frame);
    for (let child = node.firstChild; child; child = child.nextSibling)
      this.visit(child, { ...TOP_LEVEL, frame, scope: `${identity}.` });
  }

  #visitChildren(node: SyntaxNode, around: Surroundings): void {
    const { frame, depth } = around;
    let branchDepth = depth;
    let clauseDepth = depth;
    const isIf = node.name === "IfStatement";
    const isTry = node.name === "TryStatement";
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (isIf && child.name === "elif")
        this.#add(frame, child.from, 1 + depth);
      if (isTry && child.name === "except") {
        this.#add(frame, child.from, 1 + depth);
        branchDepth = depth + 1;
      }
      if (isTry && (child.name === "else" || child.name === "finally"))
        branchDepth = depth;
      if (isComprehensionClause(node, child))
        this.#add(frame, child.from, 1 + clauseDepth++);
      const nested = childDepth(node, child, depth, branchDepth);
      this.visit(child, { ...around, depth: nested });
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

/** Syntax whose errors stay inside one expression or header the score skips. */
const CONTAINED = new Set([
  "Subscript",
  "Decorator",
  "DecoratedStatement",
  "TypeDef",
  "TypeParam",
  "LiteralPattern",
  "PatternArgList",
]);

/**
 * Whether the parser kept the structure of the source. It does not know some
 * valid syntax, such as `@(a or b)`, but recovers around it. An error in a
 * block or its header can detach the code below, which would score too low.
 */
function keepsStructure(tree: Tree): boolean {
  let kept = true;
  tree.iterate({
    enter({ type, from, to, node }) {
      if (!type.isError) return;
      const parent = node.parent;
      if (parent !== null && CONTAINED.has(parent.name)) return;
      // An empty error after a statement only marks where the next one starts.
      const separates =
        from === to &&
        (parent?.name === "Script" || parent?.name === "Body") &&
        node.prevSibling?.name.endsWith("Statement") === true;
      if (!separates) kept = false;
    },
  });
  return kept;
}

/**
 * Score Python syntax. The parser is supplied by the verified companion. Source
 * that Ruff rejects may still get a score here, so Ruff has the final word.
 */
export async function scorePythonReadability(
  source: string,
  parser: LRParser,
): Promise<PythonMetric[]> {
  // Ruff does not count a byte order mark as a column either.
  const text = source.replace(/^\uFEFF/u, "");
  const parsed = familiarSyntax(text);
  const tree = parser.parse(parsed);
  if (!keepsStructure(tree))
    throw new Error("Python source could not be parsed.");
  const scorer = new ReadabilityScorer(text, parsed);
  scorer.visit(tree.topNode);
  return scorer.metrics;
}
