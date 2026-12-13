import { defineRule } from "vite-plus/lint/plugins";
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
        if (c.type !== "Identifier" || !["expect", "assert"].includes(c.name)) return;
        if (readsClock(context.sourceCode, node.arguments[0]))
          context.report({ node, messageId: "violation" });
      },
    };
  },
});
