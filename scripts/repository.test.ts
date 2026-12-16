import { execFileSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { crossesBoundary } from "./app-boundary.ts";
import { load, yamlParser } from "./repository-yaml.ts";

type Versions = Record<string, string>;
type Workspace = {
  packages: string[];
  catalog?: Versions;
  catalogs?: Record<string, Versions>;
  minimumReleaseAge: number;
  allowBuilds: Record<string, boolean>;
  overrides?: Versions;
};
const workspace = load(readFileSync("pnpm-workspace.yaml", "utf8")) as Workspace;
const manifest = (file: string) =>
  JSON.parse(readFileSync(file, "utf8")) as Record<string, Versions>;
const number = "(?:0|[1-9]\\d*)";
const identifier = "(?:" + number + "|[\\dA-Za-z-]*[A-Za-z-][\\dA-Za-z-]*)";
const exact = new RegExp(
  `^${number}\\.${number}\\.${number}(?:-${identifier}(?:\\.${identifier})*)?(?:\\+[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*)?$`,
);

function pinned(name: string, value: string, settings: Pick<Workspace, "catalog" | "catalogs">) {
  if (/^workspace:.+/.test(value)) return true;
  if (!value.startsWith("catalog:")) return exact.test(value);
  const key = value.slice(8);
  const catalog =
    key && key !== "default"
      ? settings.catalogs?.[key]
      : (settings.catalog ?? settings.catalogs?.default);
  return exact.test(catalog?.[name] ?? "");
}
const sections = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
function dependencies(file: string, data: Record<string, Versions>) {
  for (const section of sections) {
    for (const [name, value] of Object.entries(data[section] ?? {})) {
      expect(
        pinned(name, value, workspace),
        `${file} ${section} must pin ${name} to an exact version, workspace reference or exact catalog entry. Found ${value}.`,
      ).toBe(true);
    }
  }
}
const allowBuilds = {
  "cpu-features": false,
  electron: true,
  "electron-winstaller": false,
  koffi: false,
  "node-pty": false,
  "onnxruntime-node": false,
  ssh2: false,
};
function settings(
  data: Pick<Workspace, "minimumReleaseAge" | "allowBuilds" | "overrides">,
  version: string,
  installed: { version: string; dependencies: Versions },
) {
  expect(data.minimumReleaseAge, "pnpm-workspace.yaml must keep minimumReleaseAge at 4320.").toBe(
    4320,
  );
  expect(
    data.allowBuilds,
    "pnpm-workspace.yaml must keep allowBuilds equal to the recorded package approvals.",
  ).toEqual(allowBuilds);
  expect(version, "package.json must pin vite-plus to the installed version.").toBe(
    installed.version,
  );
  expect(
    data.overrides?.vite,
    "pnpm-workspace.yaml must override vite with the exact core alias required by vite-plus.",
  ).toBe(installed.dependencies.vite);
}
const scriptAllowed = (file: string) =>
  file.startsWith("apps/android/") || !/[.](?:mjs|cjs|js)$/.test(file);
test("workspace manifests and tracked scripts follow repository rules", () => {
  for (const file of globSync([
    "package.json",
    ...workspace.packages.map((pattern) => pattern + "/package.json"),
  ]))
    dependencies(file, manifest(file));
  settings(
    workspace,
    manifest("package.json").devDependencies["vite-plus"],
    JSON.parse(readFileSync("node_modules/vite-plus/package.json", "utf8")),
  );
  for (const file of execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
    .split("\0")
    .filter((file) => !scriptAllowed(file))) {
    throw new Error(
      `${file} must be TypeScript. Tracked JavaScript outside apps/android is forbidden.`,
    );
  }
});
test("workspace rules distinguish exact pins, catalog lookups and workspace links", () => {
  const catalogs = {
    catalog: { a: "1.2.3" },
    catalogs: { beta: { a: "1.0.0-beta.2+build" }, bad: { a: "^1.2.3" } },
  };
  for (const value of ["1.2.3", "workspace:*", "catalog:", "catalog:beta"])
    expect(pinned("a", value, catalogs)).toBe(true);
  for (const value of [
    "1",
    "1.2",
    "^1.0.0",
    "~1.0.0",
    "latest",
    "1.0.0-01",
    "catalog:bad",
    "catalog:missing",
    "workspace:",
  ])
    expect(pinned("a", value, catalogs)).toBe(false);
  expect(pinned("b", "catalog:", catalogs)).toBe(false);
  for (const section of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ])
    expect(() => dependencies("fixture", { [section]: { a: "*" } })).toThrow(section);
  for (const extension of ["js", "mjs", "cjs"]) {
    expect(scriptAllowed("apps/android/a." + extension)).toBe(true);
    expect(scriptAllowed("apps/android2/a." + extension)).toBe(false);
  }
  expect(scriptAllowed("scripts/a.ts")).toBe(true);
});
test("the release age, build approvals and Vite pair cannot drift", () => {
  const fixture = {
    minimumReleaseAge: 4320,
    allowBuilds: {
      "cpu-features": false,
      electron: true,
      "electron-winstaller": false,
      koffi: false,
      "node-pty": false,
      "onnxruntime-node": false,
      ssh2: false,
    },
    overrides: { vite: "core@1" },
  };
  const installed = { version: "2", dependencies: { vite: "core@1" } };
  settings(fixture, "2", installed);
  expect(() => settings({ ...fixture, overrides: undefined }, "2", installed)).toThrow(
    "pnpm-workspace.yaml must override vite",
  );
  for (const change of [
    { minimumReleaseAge: 0 },
    { allowBuilds: {} },
    { overrides: { vite: "core@2" } },
  ])
    expect(() => settings({ ...fixture, ...change }, "2", installed)).toThrow();
  expect(() => settings(fixture, "1", installed)).toThrow();
});
test("imports respect app boundaries", () => {
  const apps = new Map([
    ["@demo/b", "b"],
    ["a", "a"],
  ]);
  for (const file of ["apps/a/src/index.ts", "packages/a/src/index.ts"]) {
    for (const source of ["../../../apps/b/src", "@demo/b", "@demo/b/types"])
      expect(crossesBoundary(file, source, apps)).toBe(true);
    for (const source of ["./local", "@demo/b-utils", "../../../packages/a"])
      expect(crossesBoundary(file, source, apps)).toBe(false);
  }
  expect(crossesBoundary("apps/a/index.ts", "a", apps)).toBe(false);
  expect(crossesBoundary("packages/a/index.ts", "a", apps)).toBe(true);
  expect(crossesBoundary("scripts/index.ts", "a", apps)).toBe(false);
});

test("a missing YAML parser identifies its source and the affected checks", () => {
  expect(() =>
    yamlParser(() => {
      throw new Error("missing");
    }),
  ).toThrow(
    "Workspace, gate and workflow checks require js-yaml from the desktop app's electron-builder dependency through builder-util.",
  );
});
