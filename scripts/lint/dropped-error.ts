import { defineRule, type ESTree } from "vite-plus/lint/plugins";
import { localFunction, property } from "./syntax.ts";
export default defineRule({
  meta: {
    docs: {
      description:
        "Check the first use of local handler parameters and top-level throws, leaving branching assignments and imported handlers to review.",
    },
    messages: { violation: "Read the caught error or throw from the handler’s top level." },
  },
  create(context) {
    const source = context.sourceCode;
    function check(handler: ESTree.Node | undefined) {
      if (
        handler?.type !== "CatchClause" &&
        handler?.type !== "FunctionDeclaration" &&
        handler?.type !== "FunctionExpression" &&
        handler?.type !== "ArrowFunctionExpression"
      )
        return;
      if (!handler.body) return;
      const param =
        handler.type === "CatchClause"
          ? handler.param
          : handler.params.find((p) => p.type !== "Identifier" || p.name !== "this");
      if (
        handler.body.type === "BlockStatement" &&
        handler.body.body.some((s) => s.type === "ThrowStatement")
      )
        return;
      if (
        param &&
        source
          .getDeclaredVariables(handler)
          .some(
            (v) =>
              v.identifiers.some(
                (id) => id.range[0] >= param.range[0] && id.range[1] <= param.range[1],
              ) && v.references.find((ref) => ref.identifier.range[0] >= param.range[1])?.isRead(),
          )
      )
        return;
      context.report({ node: handler, messageId: "violation" });
    }
    return {
      CatchClause: check,
      CallExpression(node) {
        const method = property(node.callee);
        if (method !== "catch" && method !== "then") return;
        const arg = node.arguments[method === "catch" ? 0 : 1];
        check(localFunction(source, arg));
      },
    };
  },
});
