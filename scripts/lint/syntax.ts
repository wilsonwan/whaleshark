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

export function runnerName(source: SourceCode, node: ESTree.Node) {
  const member = node.type === "MemberExpression";
  const id = member ? node.object : node;
  if (id.type !== "Identifier") return;
  const spec = binding(source, id)?.defs[0]?.node;
  if (!spec) return member ? undefined : id.name;
  if (
    spec.parent?.type !== "ImportDeclaration" ||
    !["vite-plus/test", "vitest", "@jest/globals"].includes(spec.parent.source.value)
  )
    return;
  if (member) return spec.type === "ImportNamespaceSpecifier" ? property(node) : undefined;
  if (spec.type === "ImportSpecifier")
    return spec.imported.type === "Identifier" ? spec.imported.name : spec.imported.value;
}

export function numericValue(
  source: SourceCode,
  input: ESTree.Node,
  seen = new Set<ESTree.Node>(),
): number | undefined {
  const node = unwrap(input);
  if (node.type === "Literal") return typeof node.value === "number" ? node.value : undefined;
  if (node.type === "Identifier") {
    const init = initializer(source, node);
    if (init === node || seen.has(init)) return;
    seen.add(init);
    const value = numericValue(source, init, seen);
    seen.delete(init);
    return value;
  }
  if (node.type === "UnaryExpression" && node.operator === "-") {
    const value = numericValue(source, node.argument, seen);
    return value === undefined ? undefined : -value;
  }
  if (node.type !== "BinaryExpression") return;
  const left = numericValue(source, node.left, seen);
  const right = numericValue(source, node.right, seen);
  if (left === undefined || right === undefined) return;
  switch (node.operator) {
    case "+":
      return left + right;
    case "-":
      return left - right;
    case "*":
      return left * right;
    case "/":
      return left / right;
    case "%":
      return left % right;
    case "**":
      return left ** right;
    default:
      return;
  }
}
