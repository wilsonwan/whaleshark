import type { ESTree, SourceCode, Scope } from "vite-plus/lint/plugins";
export function binding(source: SourceCode, node: ESTree.Node | undefined) {
  if (node?.type !== "Identifier") return;
  for (let scope: Scope | null = source.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set.get(node.name);
    if (variable) return variable;
  }
}
export function property(node: ESTree.Node) {
  if (node.type !== "MemberExpression") return;
  if (!node.computed && node.property.type === "Identifier") return node.property.name;
  if (node.property.type === "Literal" && typeof node.property.value === "string")
    return node.property.value;
}
