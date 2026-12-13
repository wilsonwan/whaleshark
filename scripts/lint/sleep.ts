import type { ESTree, SourceCode } from "vite-plus/lint/plugins";
import { binding, property } from "./syntax.ts";
function delayed(arg: ESTree.Argument | undefined) {
  if (!arg || arg.type === "SpreadElement") return false;
  if (arg.type === "Literal") return typeof arg.value === "number" && arg.value > 0;
  return (
    !(arg.type === "UnaryExpression" && arg.operator === "-") &&
    !(arg.type === "Identifier" && arg.name === "undefined")
  );
}
function timerImport(source: SourceCode, callee: ESTree.Node) {
  const member = callee.type === "MemberExpression";
  const spec = binding(source, member ? callee.object : callee)?.defs[0]?.node;
  if (
    spec?.parent?.type !== "ImportDeclaration" ||
    spec.parent.source.value !== "node:timers/promises"
  )
    return false;
  if (member) return property(callee) === "setTimeout";
  return (
    spec.type === "ImportSpecifier" &&
    (spec.imported.type === "Identifier" ? spec.imported.name : spec.imported.value) ===
      "setTimeout"
  );
}
function resolvesPromise(node: ESTree.CallExpression, source: SourceCode) {
  const callback = node.arguments[0];
  for (let p: ESTree.Node | null = node.parent; p; p = p.parent) {
    if (p.type !== "ArrowFunctionExpression" && p.type !== "FunctionExpression") continue;
    const outer = p.parent;
    if (
      outer.type !== "NewExpression" ||
      outer.callee.type !== "Identifier" ||
      outer.callee.name !== "Promise"
    )
      continue;
    const resolve = p.params[0];
    if (resolve?.type !== "Identifier") return false;
    return binding(source, resolve)?.references.some(
      ({ identifier }) =>
        identifier === callback ||
        ((callback?.type === "ArrowFunctionExpression" ||
          callback?.type === "FunctionExpression") &&
          identifier.parent.type === "CallExpression" &&
          identifier.parent.callee === identifier &&
          identifier.range[0] >= callback.range[0] &&
          identifier.range[1] <= callback.range[1]),
    );
  }
  return false;
}
export function sleeps(node: ESTree.CallExpression, source: SourceCode) {
  const callee = node.callee;
  const name = callee.type === "Identifier" ? callee.name : property(callee);
  if (timerImport(source, callee) || name === "sleep" || name === "delay")
    return delayed(node.arguments[0]);
  return name === "setTimeout" && delayed(node.arguments[1]) && resolvesPromise(node, source);
}
