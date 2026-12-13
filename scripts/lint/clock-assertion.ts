import { defineRule, type ESTree } from "vite-plus/lint/plugins";
import { readsClock } from "./clock.ts";
export default defineRule({
  meta: {
    docs: {
      description:
        "Trace clock expressions through local variables and arithmetic and leave calls into other functions to review.",
    },
    messages: { violation: "Assert the observed event or state instead of a wall-clock reading." },
  },
  create(context) {
    return {
      CallExpression(node) {
        const c = node.callee;
        let target: ESTree.Node = c;
        while (target.type === "MemberExpression") target = target.object;
        const direct = c.type === "Identifier" && ["expect", "assert"].includes(c.name);
        const matcher =
          target.type === "CallExpression" &&
          target.callee.type === "Identifier" &&
          target.callee.name === "expect";
        if (
          (direct && readsClock(context.sourceCode, node.arguments[0])) ||
          (matcher && node.arguments.some((arg) => readsClock(context.sourceCode, arg)))
        )
          context.report({ node, messageId: "violation" });
      },
    };
  },
});
