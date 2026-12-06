import { Linter, type Rule } from "eslint";

import { parseReadabilityScore } from "./metric-message.js";

const functionTypes = new Set([
  "ArrowFunctionExpression",
  "FunctionDeclaration",
  "FunctionExpression",
]);

const decisionTypes = [
  "IfStatement",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
  "SwitchStatement",
  "CatchClause",
  "ConditionalExpression",
] as const;

interface Frame {
  readonly node: Rule.Node;
  score: number;
  nesting: number;
  line: number;
  cost: number;
}

function isFunction(node: Rule.Node): boolean {
  return functionTypes.has(node.type);
}

export const readabilityComplexityRule: Rule.RuleModule = {
  meta: {
    type: "suggestion",
    schema: [],
    messages: { metric: "zedbee-readability:{{score}}:{{line}}:{{cost}}" },
  },
  create(context) {
    const frames: Frame[] = [];
    const nested = new WeakSet<object>();
    const current = (): Frame | undefined => frames.at(-1);
    const enterDecision = (node: Rule.Node, addsNesting = true): void => {
      const frame = current();
      if (frame === undefined) return;
      const isElseIf =
        node.type === "IfStatement" &&
        node.parent?.type === "IfStatement" &&
        node.parent.alternate === node;
      const cost =
        1 + (isElseIf ? Math.max(0, frame.nesting - 1) : frame.nesting);
      frame.score += cost;
      if (cost > frame.cost) {
        frame.cost = cost;
        frame.line = node.loc?.start.line ?? 0;
      }
      if (addsNesting && !isElseIf) {
        frame.nesting += 1;
        nested.add(node);
      }
    };
    const exitDecision = (node: Rule.Node): void => {
      const frame = current();
      if (frame !== undefined && nested.has(node)) frame.nesting -= 1;
    };
    const logical = (node: Rule.Node): void => {
      const frame = current();
      if (frame === undefined || node.type !== "LogicalExpression") return;
      if (
        node.parent?.type !== "LogicalExpression" ||
        node.parent.operator !== node.operator
      ) {
        frame.score += 1;
        if (frame.cost < 1) {
          frame.cost = 1;
          frame.line = node.loc?.start.line ?? 0;
        }
      }
    };

    const listeners: Rule.RuleListener = {
      onCodePathStart(_codePath, node) {
        if (isFunction(node))
          frames.push({ node, score: 0, nesting: 0, line: 0, cost: 0 });
      },
      onCodePathEnd(_codePath, node) {
        if (!isFunction(node)) return;
        const frame = frames.pop();
        if (frame === undefined || frame.node !== node) {
          throw new Error("Readability complexity traversal became unbalanced");
        }
        context.report({
          node,
          messageId: "metric",
          data: { score: frame.score, line: frame.line, cost: frame.cost },
        });
      },
      LogicalExpression: logical,
    };

    for (const type of decisionTypes) {
      listeners[type] = enterDecision;
      listeners[`${type}:exit`] = exitDecision;
    }
    return listeners;
  },
};

export function scoreReadabilityComplexities(source: string): number[] {
  const linter = new Linter({ configType: "flat" });
  const messages = linter.verify(source, [
    {
      languageOptions: { ecmaVersion: "latest", sourceType: "module" },
      plugins: {
        zedbee: { rules: { readability: readabilityComplexityRule } },
      },
      rules: { "zedbee/readability": "error" },
    },
  ]);
  return messages.flatMap((message) => {
    const score = parseReadabilityScore(message.message);
    return score === undefined ? [] : [score];
  });
}

export function scoreReadabilityComplexity(source: string): number {
  const scores = scoreReadabilityComplexities(source);
  if (scores.length !== 1)
    throw new Error("Expected exactly one function complexity metric");
  return scores[0]!;
}
