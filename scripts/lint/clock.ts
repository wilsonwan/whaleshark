import type { ESTree, SourceCode } from "vite-plus/lint/plugins";
import { binding, property } from "./syntax.ts";
function path(source: SourceCode, node: ESTree.Node): string {
  if (node.type === "Identifier") return binding(source, node)?.defs.length ? "" : node.name;
  if (node.type === "MemberExpression") return path(source, node.object) + "." + property(node);
  return "";
}
export function readsClock(
  source: SourceCode,
  node: ESTree.Node | undefined | null,
  seen = new Set<ESTree.Node>(),
): boolean {
  if (!node) return false;
  const reads = (child: ESTree.Node) => readsClock(source, child, seen);
  switch (node.type) {
    case "NewExpression":
      return path(source, node.callee) === "Date" && !node.arguments.length;
    case "CallExpression": {
      const name = path(source, node.callee);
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
      if (!variable || seen.has(node)) return false;
      seen.add(node);
      const write = variable.references.findLast(
        (ref) =>
          ref.isWrite() &&
          ref.identifier.range[0] < node.range[0] &&
          (!ref.writeExpr || ref.writeExpr.range[1] <= node.range[0]),
      );
      if (!write) return false;
      return (
        readsClock(source, write.writeExpr, seen) || (write.isRead() && reads(write.identifier))
      );
    }
    case "MemberExpression":
      return (
        node.computed &&
        node.property.type === "Literal" &&
        typeof node.property.value === "number" &&
        reads(node.object)
      );
    case "UnaryExpression":
      return reads(node.argument);
    case "TSAsExpression":
    case "TSSatisfiesExpression":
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
