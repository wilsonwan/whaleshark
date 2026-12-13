import type { ESTree, SourceCode, Variable } from "vite-plus/lint/plugins";
import { binding, property } from "./syntax.ts";
function path(node: ESTree.Node): string {
  if (node.type === "Identifier") return node.name;
  if (node.type === "MemberExpression") return path(node.object) + "." + property(node);
  return "";
}
export function readsClock(
  source: SourceCode,
  node: ESTree.Node | undefined | null,
  seen = new Set<Variable>(),
): boolean {
  if (!node) return false;
  const reads = (child: ESTree.Node) => readsClock(source, child, seen);
  switch (node.type) {
    case "NewExpression":
      return path(node.callee) === "Date" && !node.arguments.length;
    case "CallExpression": {
      const name = path(node.callee);
      if (["Date.now", "performance.now", "process.hrtime", "process.hrtime.bigint"].includes(name))
        return true;
      return (
        node.callee.type === "MemberExpression" &&
        ["getTime", "valueOf"].includes(property(node.callee) ?? "") &&
        reads(node.callee.object)
      );
    }
    case "Identifier": {
      const variable = binding(source, node);
      if (!variable || seen.has(variable)) return false;
      seen.add(variable);
      const write = variable.references.findLast(
        (ref) => ref.isWrite() && ref.identifier.range[0] < node.range[0],
      );
      return readsClock(source, write?.writeExpr, seen);
    }
    case "UnaryExpression":
      return reads(node.argument);
    case "TSAsExpression":
    case "TSNonNullExpression":
      return reads(node.expression);
    case "LogicalExpression":
    case "BinaryExpression":
      return reads(node.left) || reads(node.right);
    case "ConditionalExpression":
      return reads(node.test) || reads(node.consequent) || reads(node.alternate);
    default:
      return false;
  }
}
