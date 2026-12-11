import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { parseManifest, readManifest, verifyBundle } from "../apps/server/src/bundle/manifest.ts";
import { keptPackages } from "../apps/server/src/bundle/native.ts";
import { protocolMajor } from "../packages/protocol/src/index.ts";
import {
  buildLib,
  buildServerBundle,
  bundleVersion,
  checkoutRoot,
  copyKeptPackages,
  libProblem,
  replaceFolder,
  testModules,
  writeManifest,
  type BuiltFile,
} from "./server-bundle.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-sb-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function put(base: string, files: Record<string, string | Buffer>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), content, { mode: path === "node" ? 0o755 : 0o644 });
  }
}

describe("the version", () => {
  test("is the package's, with the build id after +", () => {
    expect(bundleVersion("0.0.1", undefined)).toBe("0.0.1");
    expect(bundleVersion("0.0.1", "0123456789ab")).toBe("0.0.1+0123456789ab");
    expect(bundleVersion("0.0.1", "a.b-c")).toBe("0.0.1+a.b-c");
  });

  test.each(["", "a b", "a+b", "a/b", "x".repeat(41)])("the build id %j is refused", (id) => {
    expect(() => bundleVersion("0.0.1", id)).toThrow("The build id is");
  });

  test("a package version that is not a version is refused", () => {
    expect(() => bundleVersion("one", undefined)).toThrow("not a version");
  });
});

describe("the modules only tests use", () => {
  const src = "/repo/apps/server/src";

  test.each([
    "server.test.ts",
    "test-support.ts",
    "dictation/test-dictation.ts",
    "dictation/engine-test-support.ts",
    "fake-agent.ts",
    "dictation/fake-backend.ts",
    "claude-code-stand-in.ts",
    "claude-code-stand-in-scripts.ts",
  ])("%s is one", (path) => {
    expect(testModules([`${src}/${path}`], [src])).toEqual([`${src}/${path}`]);
  });

  test.each(["server.ts", "dictation/real-backend.ts", "latest-version.ts", "attest.ts"])(
    "%s is not",
    (path) => {
      expect(testModules([`${src}/${path}`], [src])).toEqual([]);
    },
  );

  test("only modules under the given folders count, and a query is ignored", () => {
    expect(testModules(["/other/fake-agent.ts", "/repo/node_modules/x/fake-x.ts"], [src])).toEqual(
      [],
    );
    expect(testModules([`${src}/fake-agent.ts?v=1`], [src])).toEqual([`${src}/fake-agent.ts`]);
    expect(testModules([`/repo/apps/server/src-extra/fake-agent.ts`], [src])).toEqual([]);
  });

  const entries: BuiltFile[] = [
    { fileName: "main.js", type: "chunk", isEntry: true, moduleIds: [`${src}/main.ts`] },
    { fileName: "engine-program.js", type: "chunk", isEntry: true, moduleIds: [] },
    { fileName: "host-main.js", type: "chunk", isEntry: true, moduleIds: [] },
  ];

  test("the build fails when an output holds one", () => {
    expect(libProblem(entries, [src])).toBeUndefined();
    const withFake = [
      ...entries,
      { fileName: "chunk.js", type: "chunk" as const, moduleIds: [`${src}/fake-agent.ts`] },
    ];
    expect(libProblem(withFake, [src])).toContain(`${src}/fake-agent.ts`);
  });

  test("the build fails when an output sits in a folder or a program is missing", () => {
    expect(libProblem([...entries, { fileName: "assets/x.wasm", type: "asset" }], [src])).toContain(
      "assets/x.wasm",
    );
    expect(libProblem(entries.slice(0, 1), [src])).toContain("engine-program.js is not built");
    expect(
      libProblem([{ ...(entries[0] as BuiltFile), isEntry: false }, ...entries.slice(1)], [src]),
    ).toContain("main.js is not built");
  });
});

describe("the built server", () => {
  let lib: string;
  beforeEach(async () => {
    lib = join(root, "lib");
    await buildLib(checkoutRoot, lib);
  });

  test("holds its programs beside each other, and the stand-in for the fake backend", () => {
    const names = readdirSync(lib);
    expect(names).toContain("main.js");
    expect(names).toContain("engine-program.js");
    expect(names).toContain("host-main.js");
    expect(names.every((name) => name.endsWith(".js"))).toBe(true);
    const code = names.map((name) => readFileSync(join(lib, name), "utf8")).join("\n");
    expect(code).toContain("The fake speech backend is not part of the server bundle");
    expect(code).not.toContain("fake-1.0.0");
    expect(code).not.toContain("scripted stand-in");
  });

  test("leaves the kept packages as imports", () => {
    const name = readdirSync(lib).find((entry) => entry.startsWith("real-backend-")) ?? "";
    expect(readFileSync(join(lib, name), "utf8")).toContain('from "transcribe-cpp"');
  });
});

describe("the kept packages", () => {
  function makeStore(): { server: string } {
    const server = join(root, "srv");
    put(server, { "package.json": "{}" });
    put(join(root, "store", "a", "node_modules", "a"), {
      "package.json": '{"name":"a"}',
      "index.js": "a",
      "sub/x.js": "x",
      "node_modules/nested/package.json": "{}",
    });
    put(join(root, "store", "b", "node_modules", "b"), {
      "package.json": '{"name":"b"}',
      "b.node": "b",
      "linux/b.node": "linux",
      "musl/b.node": "musl",
    });
    mkdirSync(join(server, "node_modules"), { recursive: true });
    symlinkSync(join(root, "store", "a", "node_modules", "a"), join(server, "node_modules", "a"));
    symlinkSync(
      join(root, "store", "b", "node_modules", "b"),
      join(root, "store", "a", "node_modules", "b"),
    );
    return { server };
  }
  const packages = [
    { name: "a", reason: "a" },
    { name: "b", dependent: "a", reason: "b", skip: ["musl"] },
  ];

  test("are copied as packages from the folder of their dependent, without links", () => {
    const { server } = makeStore();
    const into = join(root, "out");
    copyKeptPackages(packages, server, into);
    const files = (name: string) =>
      readdirSync(join(into, "node_modules", name), { recursive: true }).toSorted((a, b) =>
        a < b ? -1 : 1,
      );
    expect(files("a")).toEqual(["index.js", "package.json", "sub", "sub/x.js"]);
    expect(files("b")).toEqual(["b.node", "linux", "linux/b.node", "package.json"]);
    expect(lstatSync(join(into, "node_modules", "b")).isSymbolicLink()).toBe(false);
    expect(statSync(join(into, "node_modules", "a", "index.js")).mode & 0o777).toBe(0o644);
  });

  test("a package that is not found fails", () => {
    const { server } = makeStore();
    expect(() => copyKeptPackages([{ name: "missing", reason: "x" }], server, root)).toThrow(
      "Cannot find the package missing",
    );
  });

  test("a package that is found only from its dependent is not found from the server", () => {
    const { server } = makeStore();
    expect(() => copyKeptPackages([{ name: "b", reason: "x" }], server, root)).toThrow(
      "Cannot find the package b",
    );
  });

  test("a package that comes before its dependent fails", () => {
    const { server } = makeStore();
    expect(() => copyKeptPackages(packages.toReversed(), server, root)).toThrow("comes after");
  });

  test("a link inside a package fails the copy", () => {
    const { server } = makeStore();
    symlinkSync("/bin/sh", join(root, "store", "a", "node_modules", "a", "link.js"));
    expect(() => copyKeptPackages(packages, server, join(root, "out"))).toThrow("no links");
  });

  test("the real ones are all found", () => {
    const into = join(root, "out");
    copyKeptPackages(keptPackages, join(checkoutRoot, "apps", "server"), into);
    for (const entry of keptPackages) {
      expect(existsSync(join(into, "node_modules", entry.name, "package.json"))).toBe(true);
    }
    expect(existsSync(join(into, "node_modules", "@koromix", "koffi-linux-x64", "musl_x64"))).toBe(
      false,
    );
    expect(existsSync(join(into, "node_modules", "@koromix", "koffi-linux-x64", "linux_x64"))).toBe(
      true,
    );
  });
});

describe("the manifest", () => {
  const fields = {
    version: "1.2.3",
    node: "26.15.0",
    protocol: protocolMajor,
    entry: "lib/main.js",
  };

  test("lists every file but itself, sorted, with its size and hash, and is valid", () => {
    put(root, { "lib/main.js": "main", node: "node", "package.json": "{}", "NODE-LICENSE": "l" });
    const manifest = writeManifest(root, fields);
    expect(manifest.files.map((file) => file.path)).toEqual([
      "NODE-LICENSE",
      "lib/main.js",
      "node",
      "package.json",
    ]);
    expect(manifest.files[1]).toEqual({
      path: "lib/main.js",
      size: 4,
      sha256: createHash("sha256").update("main").digest("hex"),
    });
    expect(readManifest(root)).toEqual(parseManifest(manifest));
    expect(verifyBundle(root, manifest)).toBeUndefined();
    expect(manifest).toMatchObject({ platform: "linux", arch: "x64", protocol: protocolMajor });
  });

  test("a symbolic link in the bundle fails", () => {
    put(root, { "lib/main.js": "main" });
    symlinkSync("/bin/sh", join(root, "lib", "link.js"));
    expect(() => writeManifest(root, fields)).toThrow("is a symbolic link");
    expect(existsSync(join(root, "bundle.json"))).toBe(false);
  });

  test("an entry that is not a file fails", () => {
    put(root, { "lib/other.js": "x" });
    expect(() => writeManifest(root, fields)).toThrow("is not a file");
    expect(existsSync(join(root, "bundle.json"))).toBe(false);
  });
});

describe("replacing the output", () => {
  test("puts the new folder in place of the old one", () => {
    put(root, { "new/a": "new", "old/b": "old" });
    replaceFolder(join(root, "new"), join(root, "old"));
    expect(readdirSync(join(root, "old"))).toEqual(["a"]);
    expect(existsSync(join(root, "new"))).toBe(false);
  });

  test("a link in the place of the output is removed without following it", () => {
    put(root, { "new/a": "new", "elsewhere/keep.txt": "kept" });
    symlinkSync(join(root, "elsewhere"), join(root, "out"));
    replaceFolder(join(root, "new"), join(root, "out"));
    expect(lstatSync(join(root, "out")).isDirectory()).toBe(true);
    expect(readFileSync(join(root, "elsewhere", "keep.txt"), "utf8")).toBe("kept");
    expect(readdirSync(join(root, "out"))).toEqual(["a"]);
  });

  test("a link inside the old output is removed without following it", () => {
    put(root, { "new/a": "new", "elsewhere/keep.txt": "kept", "out/x": "x" });
    symlinkSync(join(root, "elsewhere"), join(root, "out", "link"));
    replaceFolder(join(root, "new"), join(root, "out"));
    expect(readFileSync(join(root, "elsewhere", "keep.txt"), "utf8")).toBe("kept");
  });
});

describe("building the whole bundle", () => {
  const version = "1.2.3";
  function runtimeIn(cacheDir: string) {
    const source = join(root, "source", `node-v${version}-linux-x64`);
    put(source, {
      "bin/node": "#!/bin/sh\necho v1.2.3\n",
      "bin/npm": "npm",
      LICENSE: "The licence",
      "include/node.h": "header",
    });
    mkdirSync(cacheDir, { recursive: true });
    const archive = join(cacheDir, `node-v${version}-linux-x64.tar.xz`);
    execFileSync("tar", [
      "-cJf",
      archive,
      "-C",
      join(root, "source"),
      `node-v${version}-linux-x64`,
    ]);
    const sha256 = createHash("sha256").update(readFileSync(archive)).digest("hex");
    return {
      version,
      url: `https://nodejs.org/dist/v${version}/${archive.split("/").pop()}`,
      sha256,
    };
  }

  test("holds exactly the Node, its licence, lib, the kept packages, package.json and the manifest", async () => {
    const cacheDir = join(root, "cache");
    const outDir = join(root, "dist", "bundle", "linux-x64");
    const node = runtimeIn(cacheDir);
    const result = await buildServerBundle({
      checkout: checkoutRoot,
      outDir,
      buildId: "abc123",
      node,
      cacheDir,
    });
    expect(result.version).toMatch(/^\d+\.\d+\.\d+\+abc123$/);
    expect(readdirSync(outDir).sort()).toEqual([
      "NODE-LICENSE",
      "bundle.json",
      "lib",
      "node",
      "node_modules",
      "package.json",
    ]);
    expect(readdirSync(join(root, "dist", "bundle"))).toEqual(["linux-x64"]);
    expect(statSync(join(outDir, "node")).mode & 0o777).toBe(0o755);
    expect(statSync(join(outDir, "NODE-LICENSE")).mode & 0o777).toBe(0o644);
    expect(readFileSync(join(outDir, "NODE-LICENSE"), "utf8")).toBe("The licence");
    expect(JSON.parse(readFileSync(join(outDir, "package.json"), "utf8"))).toEqual({
      name: "whaleshark-server",
      version: result.version,
      type: "module",
      private: true,
    });
    const manifest = readManifest(outDir);
    expect(manifest).toMatchObject({
      version: result.version,
      node: version,
      protocol: protocolMajor,
      entry: "lib/main.js",
    });
    expect(verifyBundle(outDir, manifest)).toBeUndefined();
    expect(readdirSync(join(outDir, "node_modules")).sort()).toEqual([
      "@koromix",
      "@transcribe-cpp",
      "@xterm",
      "koffi",
      "node-pty",
      "transcribe-cpp",
    ]);
    expect(readdirSync(join(outDir, "node_modules", "node-pty", "prebuilds"))).toEqual([
      "linux-x64",
    ]);
  }, 60_000);

  test("a bundle over the size limit fails and leaves the old output and no temporary folder", async () => {
    const cacheDir = join(root, "cache");
    const outDir = join(root, "dist", "bundle", "linux-x64");
    put(outDir, { "old.txt": "old" });
    const node = runtimeIn(cacheDir);
    await expect(
      buildServerBundle({ checkout: checkoutRoot, outDir, node, cacheDir, maxBytes: 1000 }),
    ).rejects.toThrow("over the limit of 1000");
    expect(readdirSync(join(root, "dist", "bundle"))).toEqual(["linux-x64"]);
    expect(readdirSync(outDir)).toEqual(["old.txt"]);
  }, 60_000);

  test("a Node archive with another SHA-256 fails the build before anything is read from it", async () => {
    const cacheDir = join(root, "cache");
    const outDir = join(root, "dist", "bundle", "linux-x64");
    const node = { ...runtimeIn(cacheDir), sha256: "0".repeat(64) };
    await expect(
      buildServerBundle({ checkout: checkoutRoot, outDir, node, cacheDir }),
    ).rejects.toThrow("not the pinned");
    expect(readdirSync(join(root, "dist", "bundle"))).toEqual([]);
  }, 60_000);
});
