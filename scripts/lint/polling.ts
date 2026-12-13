import { defineRule, type ESTree } from "vite-plus/lint/plugins";
import { readsClock } from "./clock.ts";
import { sleeps } from "./sleep.ts";
export default defineRule({
  meta: {
    docs: {
      description:
        "Check loop conditions and visible waits and leave deadlines hidden inside helpers to review.",
    },
    messages: {
      violation:
        "Wait for the event or stream directly instead of polling with a sleep or deadline.",
    },
  },
  create(context) {
    const loops = new Map<ESTree.Node, { sleep: boolean; deadline: boolean; wait: boolean }>();
    function mark(node: ESTree.Node, key: "sleep" | "deadline" | "wait") {
      for (let p: ESTree.Node | null = node; p; p = p.parent) {
        switch (p.type) {
          default:
            continue;
          case "FunctionDeclaration":
          case "FunctionExpression":
          case "ArrowFunctionExpression":
            if (
              key === "sleep" &&
              p.parent?.type === "NewExpression" &&
              p.parent.callee.type === "Identifier" &&
              p.parent.callee.name === "Promise"
            )
              continue;
            return;
          case "ForStatement":
          case "WhileStatement":
          case "DoWhileStatement":
          case "ForOfStatement":
          case "ForInStatement": {
            const once =
              p.type === "ForStatement"
                ? p.init
                : p.type === "ForOfStatement" || p.type === "ForInStatement"
                  ? p.right
                  : null;
            if (once && once.range[0] <= node.range[0] && node.range[1] <= once.range[1]) continue;
            const flags = loops.get(p) ?? {
              sleep: false,
              wait: p.type === "ForOfStatement" && p.await,
              deadline: false,
            };
            flags[key] = true;
            loops.set(p, flags);
            if (key !== "wait") return;
            continue;
          }
        }
      }
    }
    function condition(
      node:
        | ESTree.IfStatement
        | ESTree.ConditionalExpression
        | ESTree.ForStatement
        | ESTree.WhileStatement
        | ESTree.DoWhileStatement,
    ) {
      if (readsClock(context.sourceCode, node.test)) mark(node, "deadline");
    }
    return {
      LogicalExpression(node) {
        if (readsClock(context.sourceCode, node.left)) mark(node, "deadline");
      },
      ForOfStatement(node) {
        if (node.await) mark(node, "wait");
      },
      ForStatement: condition,
      WhileStatement: condition,
      DoWhileStatement: condition,
      IfStatement: condition,
      ConditionalExpression: condition,
      AwaitExpression(node) {
        mark(node, "wait");
      },
      CallExpression(node) {
        if (sleeps(node, context.sourceCode)) mark(node, "sleep");
      },
      "Program:exit"() {
        for (const [node, flags] of loops)
          if (flags.sleep || (flags.wait && flags.deadline))
            context.report({ node, messageId: "violation" });
      },
    };
  },
});
