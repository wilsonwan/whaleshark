import { defineRule, type ESTree } from "vite-plus/lint/plugins";
import { sleeps } from "./sleep.ts";
import { property, runnerName } from "./syntax.ts";
export default defineRule({
  meta: {
    docs: {
      description:
        "Find visible sleeps outside fake timer files and leave waits behind other helper names to review.",
    },
    messages: {
      violation: "Wait for the event itself or advance fake timers instead of sleeping.",
    },
  },
  create(context) {
    const calls: ESTree.CallExpression[] = [];
    let fake = false;
    return {
      CallExpression(node) {
        const c = node.callee;
        if (
          c.type === "MemberExpression" &&
          property(c) === "useFakeTimers" &&
          ["vi", "vitest", "jest"].includes(runnerName(context.sourceCode, c.object) ?? "")
        )
          fake = true;
        if (sleeps(node, context.sourceCode)) calls.push(node);
      },
      "Program:exit"() {
        if (!fake) for (const node of calls) context.report({ node, messageId: "violation" });
      },
    };
  },
});
