import { globSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { definePlugin, defineRule } from "vite-plus/lint/plugins";

const names = new Map(
  globSync("apps/*/package.json").map((file) => [
    (JSON.parse(readFileSync(file, "utf8")) as { name: string }).name,
    dirname(file).split(sep)[1],
  ]),
);

export function crossesBoundary(file: string, source: string, apps = names) {
  const [area, own] = relative(process.cwd(), file).split(sep);
  if (area !== "apps" && area !== "packages") return false;
  const [folder, target] = relative(process.cwd(), resolve(dirname(file), source)).split(sep);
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
        function check(node: Parameters<typeof context.report>[0]["node"] & { value?: unknown }) {
          if (typeof node.value === "string" && crossesBoundary(context.filename, node.value)) {
            context.report({ node, messageId: "boundary", data: { source: node.value } });
          }
        }
        return {
          TSImportType(node) {
            check(node.source);
          },
          TSExternalModuleReference(node) {
            check(node.expression);
          },
          ImportDeclaration(node) {
            check(node.source);
          },
          ExportNamedDeclaration(node) {
            if (node.source) check(node.source);
          },
          ExportAllDeclaration(node) {
            check(node.source);
          },
          ImportExpression(node) {
            if (node.source.type === "Literal") check(node.source);
          },
          CallExpression(node) {
            if (
              node.callee.type === "Identifier" &&
              node.callee.name === "require" &&
              node.arguments[0]?.type === "Literal"
            )
              check(node.arguments[0]);
          },
        };
      },
    }),
  },
});
