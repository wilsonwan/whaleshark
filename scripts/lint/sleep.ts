import type { ESTree, SourceCode } from "vite-plus/lint/plugins";
import { binding, property, localFunction, numericValue } from "./syntax.ts";

function delayed(source: SourceCode, arg: ESTree.Argument | undefined) {
  if (!arg || arg.type === "SpreadElement") return false;
  const value = numericValue(source, arg);
  if (value !== undefined) return value > 0;
  return arg.type !== "Literal" && !(arg.type === "Identifier" && arg.name === "undefined");
}

function timerModule(source: SourceCode, node: ESTree.Node): string | undefined {
  if (node.type === "AwaitExpression") return timerModule(source, node.argument);
  if (node.type === "Identifier") {
    const spec = binding(source, node)?.defs[0]?.node;
    if (
      spec?.parent?.type === "ImportDeclaration" &&
      (spec.type === "ImportDefaultSpecifier" || spec.type === "ImportNamespaceSpecifier")
    )
      return spec.parent.source.value;
    if (spec?.type === "VariableDeclarator" && spec.init && spec.init.type !== "Identifier")
      return timerModule(source, spec.init);
  }
  const module =
    node.type === "ImportExpression"
      ? node.source
      : node.type === "CallExpression" &&
          node.callee.type === "Identifier" &&
          node.callee.name === "require"
        ? node.arguments[0]
        : undefined;
  return module?.type === "Literal" && typeof module.value === "string" ? module.value : undefined;
}

function timerImport(source: SourceCode, callee: ESTree.Node) {
  if (callee.type === "MemberExpression" && property(callee) === "setTimeout")
    return timerModule(source, callee.object);
  if (callee.type !== "Identifier") return;
  const spec = binding(source, callee)?.defs[0]?.node;
  if (spec?.type === "ImportSpecifier" && spec.parent.type === "ImportDeclaration") {
    const name = spec.imported.type === "Identifier" ? spec.imported.name : spec.imported.value;
    if (name === "setTimeout") return spec.parent.source.value;
  }
  if (
    spec?.type === "VariableDeclarator" &&
    spec.parent.type === "VariableDeclaration" &&
    spec.parent.kind === "const" &&
    spec.id.type === "Identifier" &&
    spec.init?.type === "MemberExpression" &&
    property(spec.init) === "setTimeout"
  )
    return timerModule(source, spec.init.object);
  if (
    spec?.type === "VariableDeclarator" &&
    spec.init &&
    spec.id.type === "ObjectPattern" &&
    spec.id.properties.some(
      (p) =>
        p.type === "Property" &&
        p.key.type === "Identifier" &&
        p.key.name === "setTimeout" &&
        p.value.type === "Identifier" &&
        p.value.name === callee.name,
    )
  )
    return timerModule(source, spec.init);
}

function resolvesPromise(node: ESTree.CallExpression, source: SourceCode) {
  const arg = node.arguments[0];
  const callback = localFunction(source, arg);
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
        identifier === arg ||
        ((callback?.type === "ArrowFunctionExpression" ||
          callback?.type === "FunctionExpression" ||
          callback?.type === "FunctionDeclaration") &&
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
  const module = timerImport(source, callee);
  if (module === "node:timers/promises" || name === "sleep" || name === "delay")
    return delayed(source, node.arguments[0]);
  const globalTimer =
    name === "setTimeout" &&
    (callee.type === "Identifier"
      ? !binding(source, callee)?.defs.length
      : callee.type === "MemberExpression" &&
        callee.object.type === "Identifier" &&
        ["global", "globalThis", "window"].includes(callee.object.name));
  return (
    (module === "node:timers" || globalTimer) &&
    delayed(source, node.arguments[1]) &&
    resolvesPromise(node, source)
  );
}
