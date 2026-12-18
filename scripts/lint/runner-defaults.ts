import { defineRule, type ESTree, type SourceCode } from "vite-plus/lint/plugins";
import { initializer, property, runnerName, numericValue } from "./syntax.ts";
const factories = new Set(["each", "for", "skipIf", "runIf"]);
function base(source: SourceCode, node: ESTree.Node): string {
  const name = runnerName(source, node);
  if (name) return name;
  if (node.type === "MemberExpression") return base(source, node.object);
  if (node.type === "CallExpression" && factories.has(property(node.callee) ?? ""))
    return base(source, node.callee);
  if (node.type === "TaggedTemplateExpression") return base(source, node.tag);
  return "";
}
const tests = new Set(["test", "it", "describe", "suite"]);
const hooks = new Set([
  "beforeAll",
  "afterAll",
  "beforeEach",
  "afterEach",
  "onTestFinished",
  "onTestFailed",
]);
function options(node: ESTree.Node, keys: string[]) {
  return (
    node.type === "ObjectExpression" &&
    node.properties.some(
      (p) =>
        p.type === "Property" &&
        (p.key.type === "Identifier"
          ? !p.computed && keys.includes(p.key.name)
          : p.key.type === "Literal" &&
            typeof p.key.value === "string" &&
            keys.includes(p.key.value)),
    )
  );
}
export default defineRule({
  meta: {
    docs: {
      description:
        "Check direct runner calls and modifiers and leave wrappers and dynamic options to review.",
    },
    messages: {
      violation:
        "Use runner defaults without timeouts, retries or focus and document skips or todos directly above with // quarantine: #<issue> <why>.",
    },
  },
  create(context) {
    function quarantine(node: ESTree.Node) {
      let line = node.loc.start.line;
      for (const comment of context.sourceCode.getCommentsBefore(node).reverse()) {
        if (comment.type !== "Line" || comment.loc.end.line !== --line) break;
        if (/^\s*quarantine: #\d+\s+\S/.test(comment.value)) return true;
      }
      return false;
    }
    return {
      MemberExpression(node) {
        if (!tests.has(base(context.sourceCode, node))) return;
        const key = property(node);
        if (key === "only" || ((key === "skip" || key === "todo") && !quarantine(node)))
          context.report({ node, messageId: "violation" });
      },
      CallExpression(node) {
        const name = base(context.sourceCode, node.callee);
        const method = property(node.callee);
        if (["vi", "vitest", "jest"].includes(name)) {
          if (
            method === "setTimeout" ||
            method === "retryTimes" ||
            (method === "setConfig" &&
              node.arguments.some((a) =>
                options(initializer(context.sourceCode, a), [
                  "testTimeout",
                  "hookTimeout",
                  "retry",
                ]),
              ))
          )
            context.report({ node, messageId: "violation" });
          return;
        }
        if (!tests.has(name) && !hooks.has(name)) return;
        if (factories.has(method ?? "")) return;
        if (
          node.arguments
            .slice(1)
            .map((arg) => initializer(context.sourceCode, arg))
            .some(
              (a) =>
                options(a, ["timeout", "retry"]) ||
                numericValue(context.sourceCode, a) !== undefined,
            )
        )
          context.report({ node, messageId: "violation" });
      },
    };
  },
});
