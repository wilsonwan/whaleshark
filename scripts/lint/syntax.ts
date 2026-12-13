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

export function initializer(source: SourceCode, node: ESTree.Node) {
  const def = binding(source, node)?.defs[0]?.node;
  return def?.type === "VariableDeclarator" &&
    def.parent.type === "VariableDeclaration" &&
    def.parent.kind === "const" &&
    def.id.type === "Identifier"
    ? (def.init ?? node)
    : node;
}

export function unwrap(node: ESTree.Node): ESTree.Node {
  while (
    node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSNonNullExpression"
  )
    node = node.expression;
  return node;
}

export function localFunction(source: SourceCode, input: ESTree.Node | undefined) {
  if (!input) return;
  const node = unwrap(input);
  if (node.type !== "Identifier") return node;
  const variable = binding(source, node);
  const def = variable?.defs[0];
  if (def?.type === "FunctionName") return def.node;
  if (def?.type !== "Variable" || def.node.type !== "VariableDeclarator") return;
  const write = variable?.references.findLast(
    (ref) => ref.isWrite() && ref.identifier.range[0] < node.range[0],
  );
  const value = write?.writeExpr ?? def.node.init;
  return value ? unwrap(value) : undefined;
}
