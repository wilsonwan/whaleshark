import { globSync, readFileSync } from "node:fs";
import { loadConfigFromFile, parseSync } from "vite-plus";
import { test, expect } from "vite-plus/test";

function appConfig(file: string, config: object) {
  for (const key of ["lint", "fmt", "test"])
    expect(
      config,
      `${file} must put ${key} settings in the root vite.config.ts.`,
    ).not.toHaveProperty(key);
}
function policy(file: string, content: string) {
  const directives = content.split(";").map((item) => item.trim().split(/\s+/));
  expect(
    directives.some(([key]) => key === "script-src"),
    `${file} must specify a production script-src directive.`,
  ).toBe(true);
  for (const [directive, ...sources] of directives) {
    for (const source of sources) {
      const local = ["'none'", "'self'"];
      if (!directive.toLowerCase().startsWith("script-src"))
        local.push("'unsafe-inline'", "data:", "blob:");
      expect(
        local,
        `${file} production ${directive} must exclude remote sources and scripts must exclude inline code and eval. Found ${source}.`,
      ).toContain(source);
    }
  }
}

type Tag = { tag: string; injectTo: string; attrs: Record<string, string> };
type Plugin = { name: string; apply: string; transformIndexHtml: () => Tag[] };
type Environment = { command: "build" | "serve"; mode: string };
async function checkConfig(file: string, read: (env: Environment) => Promise<object>) {
  for (const mode of ["production", "development", "test"]) {
    const config = await read({ command: mode === "production" ? "build" : "serve", mode });
    appConfig(file, config);
    if (file.replaceAll("\\", "/") !== "apps/web/vite.config.ts" || mode !== "production") continue;
    const plugin = (config as { plugins: Plugin[] }).plugins
      .flat()
      .find((item) => item.name === "production-csp");
    expect(plugin?.apply, `${file} must apply the production CSP to builds.`).toBe("build");
    const tag = plugin!
      .transformIndexHtml()
      .find((item) => item.attrs?.["http-equiv"] === "Content-Security-Policy");
    expect(
      tag,
      `${file} must prepend the production CSP meta tag to the document head.`,
    ).toMatchObject({ tag: "meta", injectTo: "head-prepend" });
    policy(file, tag!.attrs.content ?? "");
  }
}
for (const file of globSync("apps/*/vite.config.ts")) {
  test(file + " keeps shared settings in the root", () =>
    checkConfig(file, async (env) => {
      const loaded = await loadConfigFromFile(env, file, undefined, undefined, undefined, "native");
      return loaded!.config;
    }),
  );
}
test("test mode cannot supply app-specific settings", async () => {
  await expect(
    checkConfig("fixture", async ({ mode }) => (mode === "test" ? { test: {} } : {})),
  ).rejects.toThrow("test settings");
});
test("production HTML must place the checked policy first in the head", async () => {
  const attrs = { "http-equiv": "Content-Security-Policy", content: "script-src 'self'" };
  const check = (changes: Partial<Tag>) =>
    checkConfig("apps/web/vite.config.ts", async () => ({
      plugins: [
        {
          name: "production-csp",
          apply: "build",
          transformIndexHtml: () => [{ tag: "meta", injectTo: "head-prepend", attrs, ...changes }],
        },
      ],
    }));
  await check({});
  for (const change of [
    { tag: "div" },
    { injectTo: "body" },
    { attrs: { ...attrs, "http-equiv": "Other" } },
  ])
    await expect(check(change)).rejects.toThrow("meta tag");
  await expect(check({ attrs: { ...attrs, content: "script-src 'unsafe-eval'" } })).rejects.toThrow(
    "unsafe-eval",
  );
});
test("app settings and production directives reject forbidden values", () => {
  appConfig("fixture", { build: {} });
  for (const key of ["lint", "fmt", "test"])
    expect(() => appConfig("fixture", { [key]: {} })).toThrow(key);
  policy("fixture", "script-src 'self'; style-src 'unsafe-inline'; img-src data:");
  for (const content of [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "script-src 'unsafe-eval'",
    "script-src https:",
    "script-src 'self'; img-src *",
    "script-src 'self'; connect-src https://example.org",
  ])
    expect(() => policy("fixture", content)).toThrow();
});

type Node = {
  type: string;
  name?: string;
  value?: unknown;
  start: number;
  id?: Node;
  init?: Node;
  callee?: Node;
  property?: Node;
  arguments?: Node[];
  properties?: Array<{ type: string; computed: boolean; key: Node; value: Node }>;
};
function field(node: Node | undefined, key: string) {
  for (const item of node?.properties?.toReversed() ?? []) {
    if (item.type !== "Property" || item.computed) return;
    if ((item.key.name ?? item.key.value) === key) return item.value;
  }
}
function windows(file: string, source: string) {
  const parsed = parseSync(file, source);
  expect(parsed.errors, `${file} must parse before checking desktop windows.`).toEqual([]);
  let importsWindowOptions = false;
  const constructors = new Set(["BrowserWindow", "WebContentsView", "BrowserView"]);
  for (const statement of parsed.program.body) {
    if (statement.type === "ImportDeclaration" && statement.source.value === "./window") {
      importsWindowOptions ||= statement.specifiers.some(
        (specifier) =>
          specifier.type === "ImportSpecifier" &&
          specifier.imported.type === "Identifier" &&
          specifier.imported.name === "windowOptions" &&
          specifier.local.name === "windowOptions",
      );
    }
    if (statement.type === "ImportDeclaration" && statement.source.value === "electron") {
      for (const specifier of statement.specifiers) {
        if (
          specifier.type === "ImportSpecifier" &&
          specifier.imported.type === "Identifier" &&
          constructors.has(specifier.imported.name)
        )
          constructors.add(specifier.local.name);
      }
    }
  }
  function visit(value: unknown) {
    if (!value || typeof value !== "object") return;
    const node = value as Node;
    if (
      node.type === "VariableDeclarator" &&
      node.id?.name &&
      constructors.has(node.init?.name ?? node.init?.property?.name ?? "")
    )
      constructors.add(node.id.name);
    if (node.type === "NewExpression") {
      const name = node.callee?.name ?? node.callee?.property?.name ?? "";
      if (constructors.has(name)) {
        const options = node.arguments?.[0];
        if (
          file.replaceAll("\\", "/") === "apps/desktop/src/main.ts" &&
          importsWindowOptions &&
          name === "BrowserWindow" &&
          options?.type === "CallExpression" &&
          options.callee?.name === "windowOptions"
        )
          return;
        const preferences = field(options, "webPreferences");
        for (const [key, required] of Object.entries({
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        })) {
          expect(
            field(preferences, key)?.value,
            `${file}:${source.slice(0, node.start).split("\n").length} must create ${name} with webPreferences.${key} set to ${required}.`,
          ).toBe(required);
        }
      }
    }
    for (const child of Object.values(value)) visit(child);
  }
  visit(parsed.program);
}
test("every desktop window and view is isolated", () => {
  for (const file of globSync("apps/desktop/src/**/*.{ts,tsx}").filter(
    (file) => !file.includes(".test."),
  ))
    windows(file, readFileSync(file, "utf8"));
});
test("new windows and views require all three explicit preferences", () => {
  const main = "apps/desktop/src/main.ts";
  const call = "new BrowserWindow(windowOptions())";
  windows(main, 'import {windowOptions} from "./window";' + call);
  expect(() => windows(main, call)).toThrow("contextIsolation");
  const prefs = "contextIsolation:true,nodeIntegration:false,sandbox:true";
  for (const name of ["BrowserWindow", "WebContentsView", "electron.BrowserView"]) {
    const code = `new ${name}({webPreferences:{${prefs}}})`;
    windows("fixture.ts", code);
    const aliased = `const W = ${name}; ` + code.replace(name, "W");
    windows("fixture.ts", aliased);
    expect(() => windows("fixture.ts", aliased.replace("sandbox:true", "sandbox:false"))).toThrow(
      "sandbox",
    );
    expect(() => windows("fixture.ts", code.replace(prefs, prefs + ",...overrides"))).toThrow(
      "contextIsolation",
    );
    for (const [key, value] of [
      ["contextIsolation", "false"],
      ["nodeIntegration", "true"],
      ["sandbox", "false"],
    ]) {
      expect(() =>
        windows("fixture.ts", code.replace(key + ":", key + ":" + value + ",old:")),
      ).toThrow(key);
    }
    expect(() => windows("fixture.ts", `new ${name}()`)).toThrow("contextIsolation");
  }
  expect(() =>
    windows("fixture.ts", 'import {BrowserWindow as Win} from "electron";new Win({})'),
  ).toThrow("Win");
});
