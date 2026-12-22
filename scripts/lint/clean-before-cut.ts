import { defineRule, type ESTree } from "vite-plus/lint/plugins";
import { property } from "./syntax.ts";

const shorteners = new Set(["cutString", "fitContent", "keepEnd", "quote"]);
const sources = /(?:^|\/)(?:item-size|log)\.ts$/;

function flattens(argument: ESTree.Node | undefined, replacement: ESTree.Node | undefined) {
  return (
    argument?.type === "Literal" &&
    "regex" in argument &&
    argument.regex.pattern.includes("\\p{Cc}") &&
    replacement?.type === "Literal" &&
    replacement.value === " "
  );
}

export default defineRule({
  meta: {
    docs: {
      description:
        "Check that an agent adapter neither imports a function that shortens text nor replaces control characters itself. Other ways to shorten, such as slice, are left to review.",
    },
    messages: {
      violation: "Shorten agent text through the adapter's TextCleaner, which cleans it first.",
    },
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        if (!sources.test(node.source.value)) return;
        for (const specifier of node.specifiers) {
          if (specifier.type !== "ImportSpecifier") {
            context.report({ node: specifier, messageId: "violation" });
            continue;
          }
          const { imported } = specifier;
          const name = imported.type === "Identifier" ? imported.name : imported.value;
          if (shorteners.has(name)) context.report({ node: specifier, messageId: "violation" });
        }
      },
      CallExpression(node) {
        const method = property(node.callee);
        if (method !== "replace" && method !== "replaceAll") return;
        if (flattens(node.arguments[0], node.arguments[1]))
          context.report({ node, messageId: "violation" });
      },
    };
  },
});
