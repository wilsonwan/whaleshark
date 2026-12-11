import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { protocolMajor } from "../packages/protocol/src/index.ts";
import { defaultBundleDir, writeManifest } from "./server-bundle.ts";
import {
  builtEngineProgram,
  bundleEnvironment,
  checkServerBundle,
  parseCheckArgs,
  pathWithoutNode,
} from "./server-bundle-check.ts";

let root: string;
let bundle: string;
let mark: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-sbc-"));
  bundle = join(root, "bundle");
  mark = join(root, "mark");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function put(base: string, files: Record<string, string | Buffer>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), content, { mode: path === "node" ? 0o755 : 0o644 });
  }
}

function standInBundle(printed: string, extra: Record<string, string | Buffer> = {}): void {
  put(bundle, {
    node: `#!/bin/sh\necho "$@" >> '${mark}'\nif [ "$1" = --version ]; then echo ${printed}; exit 0; fi\necho "stand-in failure" >&2\nexit 3\n`,
    "NODE-LICENSE": "licence",
    "package.json": "{}",
    "lib/main.js": "export {};",
    "lib/engine-program.js": "export {};",
    ...extra,
  });
  writeManifest(bundle, {
    version: "0.0.1",
    node: "26.15.0",
    protocol: protocolMajor,
    entry: "lib/main.js",
  });
}

const check = (maxBytes?: number) => {
  const lines: string[] = [];
  const done = checkServerBundle({
    bundle,
    log: (line) => lines.push(line),
    nodeVersion: "26.15.0",
    tmpRoot: root,
    maxBytes,
  });
  return { done, lines };
};

const leftovers = () => readdirSync(root).filter((name) => name.startsWith("wsb-"));

test("the bundle is the one under apps/server/dist unless another is named", () => {
  expect(parseCheckArgs([])).toEqual({ bundle: defaultBundleDir });
  expect(parseCheckArgs(["--bundle", "/x/y"])).toEqual({ bundle: "/x/y" });
  expect(parseCheckArgs(["--bundle"])).toContain("--bundle");
  expect(parseCheckArgs(["--other"])).toContain("--other");
  expect(parseCheckArgs(["extra"])).toContain("extra");
});

test("PATH loses every folder that holds a node", () => {
  const holds = new Set(["/opt/node/bin", "/usr/bin"]);
  const path = ["/opt/node/bin", "/usr/local/bin", "/usr/bin", "", "/bin"].join(delimiter);
  expect(pathWithoutNode(path, (folder) => holds.has(folder))).toBe(
    ["/usr/local/bin", "/bin"].join(delimiter),
  );
  expect(pathWithoutNode(undefined)).toBe("");
});

test("PATH keeps the folders that hold no node, by looking in them", () => {
  const withNode = join(root, "with");
  const without = join(root, "without");
  put(withNode, { node: "#!/bin/sh\n" });
  put(without, { other: "x" });
  expect(pathWithoutNode([withNode, without].join(delimiter))).toBe(without);
});

test("the environment holds only temporary folders, an empty runtime folder and the PATH given", () => {
  const env = bundleEnvironment(join(root, "env"), "/bin");
  expect(Object.keys(env).sort((a, b) => (a < b ? -1 : 1))).toEqual([
    "HOME",
    "PATH",
    "XDG_CACHE_HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_RUNTIME_DIR",
  ]);
  expect(env.PATH).toBe("/bin");
  for (const [name, value] of Object.entries(env)) {
    if (name !== "PATH") expect(value?.startsWith(join(root, "env"))).toBe(true);
  }
  expect(readdirSync(env.XDG_RUNTIME_DIR ?? "")).toEqual([]);
});

test("a file that differs from the manifest fails first, naming it, and the copy is removed", async () => {
  standInBundle("v26.15.0");
  writeFileSync(join(bundle, "lib", "main.js"), "export const changed = true;");
  const { done } = check();
  await expect(done).rejects.toThrow(/lib\/main\.js.*(SHA-256|bytes)/);
  expect(leftovers()).toEqual([]);
  expect(readdirSync(root)).not.toContain("mark");
});

test("a file the manifest does not list fails", async () => {
  standInBundle("v26.15.0");
  writeFileSync(join(bundle, "lib", "extra.js"), "export {};");
  await expect(check().done).rejects.toThrow("lib/extra.js");
  expect(leftovers()).toEqual([]);
});

test("a file for another platform fails before any program of the bundle runs", async () => {
  const elf = Buffer.alloc(64);
  elf.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
  elf.writeUInt16LE(183, 18);
  standInBundle("v26.15.0", { "lib/other.node": elf });
  await expect(check().done).rejects.toThrow("lib/other.node is an ELF file for machine 183");
  expect(readdirSync(root)).not.toContain("mark");
  expect(leftovers()).toEqual([]);
});

test("a bundle over the size limit fails", async () => {
  standInBundle("v26.15.0");
  await expect(check(100).done).rejects.toThrow("over the limit of 100");
  expect(leftovers()).toEqual([]);
});

test("a node that prints another version fails, with both versions", async () => {
  standInBundle("v1.0.0");
  const { done, lines } = check();
  await expect(done).rejects.toThrow(/"v1\.0\.0".*v26\.15\.0/);
  expect(lines.filter((line) => line.startsWith("ok:"))).toHaveLength(2);
  expect(leftovers()).toEqual([]);
});

test("a manifest that names another Node fails", async () => {
  standInBundle("v26.15.0");
  const done = checkServerBundle({
    bundle,
    log: () => {},
    nodeVersion: "26.16.0",
    tmpRoot: root,
  });
  await expect(done).rejects.toThrow("names Node 26.15.0, not the pinned 26.16.0");
});

test("a server that ends before it listens fails with its output, and nothing is left", async () => {
  standInBundle("v26.15.0");
  await expect(check().done).rejects.toThrow(/ended with 3 before it listened.*stand-in failure/);
  expect(leftovers()).toEqual([]);
});

const locate = 'var engineProgramPath = programBeside(import.meta.url, "engine-program");\n';

test("the engine program is started from where the built server locates it", () => {
  put(bundle, { "lib/main.js": locate, "lib/engine-program.js": "" });
  expect(builtEngineProgram(bundle)).toBe(join(bundle, "lib", "engine-program.js"));
  put(bundle, { "lib/main.js": locate.replace("programBeside", "programBeside$1") });
  expect(builtEngineProgram(bundle)).toBe(join(bundle, "lib", "engine-program.js"));
});

test.each([
  [
    "no module locates it",
    { "lib/main.js": 'fork(new URL("./engine-program.ts", import.meta.url));' },
    "in 0 places",
  ],
  ["two modules locate it", { "lib/main.js": locate, "lib/chunk.js": locate }, "in 2 places"],
  [
    "it is located beside another kind of file",
    { "lib/main.mjs": locate },
    "engine-program.mjs, not",
  ],
])("the engine step fails when %s", (_, files, message) => {
  put(bundle, files);
  expect(() => builtEngineProgram(bundle)).toThrow(message);
});

test("a built module over 16 MiB is not read", () => {
  put(bundle, { "lib/main.js": Buffer.alloc(16 * 1024 * 1024 + 1, " ") });
  expect(() => builtEngineProgram(bundle)).toThrow("larger than 16777216 bytes");
});
