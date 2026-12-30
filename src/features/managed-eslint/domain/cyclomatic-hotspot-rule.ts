import type { Rule } from "eslint";

type Candidate = { node: Rule.Node; line: number; cost: number; order: number };
type Frame = {
  node: Rule.Node;
  origin: string;
  active: Candidate[];
  best?: Candidate;
  next: number;
};

/** Aggregate the classic ESLint complexity rule's one-point decisions into
 * their enclosing decisions. Each code path owns a stack, so nested functions
 * and class initializers cannot contribute to the enclosing function. */
export const cyclomaticHotspotRule: Rule.RuleModule = {
  meta: {
    type: "suggestion",
    schema: [],
    messages: { hotspot: "zedbee-cyclomatic-hotspot:{{line}}:{{cost}}" },
  },
  create(context) {
    const frames: Frame[] = [];
    const enter = (node: Rule.Node) => {
      const frame = frames.at(-1);
      if (!frame) return;
      frame.active.push({
        node,
        line: node.loc?.start.line ?? 0,
        cost: 1,
        order: frame.next++,
      });
    };
    const exit = (node: Rule.Node) => {
      const frame = frames.at(-1);
      if (!frame || frame.active.at(-1)?.node !== node) return;
      const branch = frame.active.pop()!;
      const parent = frame.active.at(-1);
      if (parent) parent.cost += branch.cost;
      if (
        !frame.best ||
        branch.cost > frame.best.cost ||
        (branch.cost === frame.best.cost && branch.order < frame.best.order)
      )
        frame.best = branch;
    };
    const listeners: Rule.RuleListener = {
      onCodePathStart(codePath, node) {
        frames.push({ node, origin: codePath.origin, active: [], next: 0 });
      },
      onCodePathEnd(_codePath, node) {
        const frame = frames.pop();
        if (!frame || frame.node !== node)
          throw new Error("Complexity traversal became unbalanced");
        if (
          [
            "function",
            "class-field-initializer",
            "class-static-block",
          ].includes(frame.origin)
        )
          context.report({
            node,
            messageId: "hotspot",
            data: { line: frame.best?.line ?? 0, cost: frame.best?.cost ?? 0 },
          });
      },
      AssignmentExpression(node) {
        if (["||=", "&&=", "??="].includes(node.operator)) enter(node);
      },
      "AssignmentExpression:exit": exit,
      MemberExpression(node) {
        if (node.optional) enter(node);
      },
      "MemberExpression:exit": exit,
      CallExpression(node) {
        if (node.optional) enter(node);
      },
      "CallExpression:exit": exit,
    };
    for (const type of [
      "CatchClause",
      "ConditionalExpression",
      "LogicalExpression",
      "ForStatement",
      "ForInStatement",
      "ForOfStatement",
      "IfStatement",
      "WhileStatement",
      "DoWhileStatement",
      "AssignmentPattern",
      "SwitchCase[test]",
    ]) {
      listeners[type] = enter;
      listeners[`${type}:exit`] = exit;
    }
    return listeners;
  },
};
