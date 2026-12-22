import { defineRule, type ESTree } from "vite-plus/lint/plugins";
import { property } from "./syntax.ts";

export default defineRule({
  meta: {
    docs: {
      description: "Find each use of localStorage by its name and leave aliases to review.",
    },
    messages: {
      violation:
        "Describe a setting in packages/protocol/src/saved-settings.ts and use useSavedSetting. What is not a setting needs its file among the exceptions in vite.config.ts.",
    },
  },
  create(context) {
    const report = (node: ESTree.Node) => context.report({ node, messageId: "violation" });
    return {
      Identifier(node) {
        if (node.name === "localStorage") report(node);
      },
      MemberExpression(node) {
        if (node.computed && property(node) === "localStorage") report(node);
      },
    };
  },
});
