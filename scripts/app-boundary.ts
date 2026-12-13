import { globSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { definePlugin, defineRule } from "vite-plus/lint/plugins";

const root = resolve(import.meta.dirname, "..");
const names = new Map(
  globSync("apps/*/package.json", { cwd: root }).map((file) => [
    (JSON.parse(readFileSync(resolve(root, file), "utf8")) as { name: string }).name,
    dirname(file).split(sep)[1],
  ]),
);

export function crossesBoundary(file: string, source: string, apps = names) {
  const [area, own] = relative(root, resolve(root, file)).split(sep);
  if (area !== "apps" && area !== "packages") return false;
  const [folder, target] = relative(root, resolve(root, dirname(file), source)).split(sep);
  const app = source.startsWith(".")
    ? folder === "apps"
      ? target
      : undefined
    : apps.get(
        source
          .split("/")
          .slice(0, source.startsWith("@") ? 2 : 1)
          .join("/"),
      );
  return !!app && (area === "packages" || own !== app);
}

export default definePlugin({
  meta: { name: "workspace" },
  rules: {
    "app-boundary": defineRule({
      meta: {
        messages: {
          boundary:
            "Apps may only import their own app source and packages must not import apps. Remove the import of {{source}}.",
        },
      },
      create(context) {
        function check(
          node: NonNullable<Parameters<typeof context.report>[0]["node"]>,
          source: unknown,
        ) {
          if (typeof source === "string" && crossesBoundary(context.filename, source)) {
            context.report({ node, messageId: "boundary", data: { source } });
          }
        }
        return {
          TSImportType(node) {
            check(node.source, node.source.value);
          },
          TSExternalModuleReference(node) {
            check(node.expression, node.expression.value);
          },
          ImportDeclaration(node) {
            check(node.source, node.source.value);
          },
          ExportNamedDeclaration(node) {
            if (node.source) check(node.source, node.source.value);
          },
          ExportAllDeclaration(node) {
            check(node.source, node.source.value);
          },
          ImportExpression(node) {
            if (node.source.type === "TemplateLiteral" && node.source.expressions.length === 0)
              check(node.source, node.source.quasis[0].value.cooked);
            if (node.source.type === "Literal") check(node.source, node.source.value);
          },
          CallExpression(node) {
            if (
              node.callee.type === "Identifier" &&
              node.callee.name === "require" &&
              node.arguments[0]?.type === "Literal"
            )
              check(node.arguments[0], node.arguments[0].value);
          },
        };
      },
    }),
  },
});
