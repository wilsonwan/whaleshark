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

type Plugin = {
  name: string;
  apply: string;
  transformIndexHtml: () => { attrs: Record<string, string> }[];
};
for (const file of globSync("apps/*/vite.config.ts")) {
  test(file + " keeps shared settings in the root", async () => {
    for (const command of ["build", "serve"] as const) {
      const loaded = await loadConfigFromFile(
        { command, mode: command === "build" ? "production" : "development" },
        file,
        undefined,
        undefined,
        undefined,
        "native",
      );
      const config = loaded!.config;
      appConfig(file, config);
      if (file.replaceAll("\\", "/") === "apps/web/vite.config.ts" && command === "build") {
        const plugin = (config.plugins as Plugin[])
          .flat()
          .find((item) => item.name === "production-csp");
        expect(plugin?.apply, `${file} must apply the production CSP to builds.`).toBe("build");
        const tag = plugin!
          .transformIndexHtml()
          .find((item) => item.attrs["http-equiv"] === "Content-Security-Policy");
        policy(file, tag?.attrs.content ?? "");
      }
    }
  });
}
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
