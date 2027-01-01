import { checkPiExtension } from "./pi-extension-check.ts";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { parseManifest, readManifest, verifyBundle } from "../apps/server/src/bundle/manifest.ts";
import { programFiles } from "../apps/server/src/guests/files.ts";
import { releasedWay, wayListName, wayListSchema } from "../apps/server/src/guests/way/source.ts";
import { isUnloaded, keptPackages } from "../apps/server/src/bundle/native.ts";
import { latestVersion, migrations } from "../apps/server/src/migrations.ts";
import { protocolMajor } from "../packages/protocol/src/index.ts";
import {
  buildLib,
  buildServerBundle,
  bundleDir,
  bundleVersion,
  checkoutRoot,
  copyKeptPackages,
  libProblem,
  machinePlatform,
  parseBundleArgs,
  replaceFolder,
  stripProgram,
  testModules,
  writeManifest,
  writeWayList,
  type BuiltFile,
} from "./server-bundle.ts";
import { debPackage } from "./test-deb.ts";
import { peFile, zipFile } from "./test-pe.ts";
import { licenceText } from "./licences/entries.ts";
import { checkWindowsBundle } from "./server-bundle-check.ts";
import { lockedPackage, windowsLauncherText, type LockedPackage } from "./windows-bundle.ts";
import type { PackOptions } from "./server-tarball.ts";

const { version: serverVersion } = JSON.parse(
  readFileSync(join(checkoutRoot, "apps/server/package.json"), "utf8"),
) as { version: string };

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

  test.each(["", "a+b", "a/b", "x".repeat(41)])("the build id %j is refused", (id) => {
    expect(() => bundleVersion("0.0.1", id)).toThrow("The build id is");
  });

  test("a package version that is not a version is refused", () => {
    expect(() => bundleVersion("one", undefined)).toThrow("not a version");
  });

  test("a nightly version replaces the package's, and takes no build id", () => {
    const env = { WHALESHARK_NIGHTLY_VERSION: "0.0.1-nightly.20261222.1" };
    expect(bundleVersion("0.0.1", undefined, env)).toBe("0.0.1-nightly.20261222.1");
    expect(() => bundleVersion("0.0.1", "abc", env)).toThrow("cannot be used with --build");
    expect(() =>
      bundleVersion("0.0.1", undefined, { WHALESHARK_NIGHTLY_VERSION: "0.0.1-nightly.1" }),
    ).toThrow("Invalid nightly version");
  });
});

describe("the platform", () => {
  test("is the machine's own, for x64 and arm64 only", () => {
    expect(machinePlatform("x64")).toBe("linux-x64");
    expect(machinePlatform("arm64")).toBe("linux-arm64");
    expect(() => machinePlatform("ia32")).toThrow("this machine is ia32");
    expect(bundleDir("linux-arm64")).toBe(
      join(checkoutRoot, "apps", "server", "dist", "bundle", "linux-arm64"),
    );
  });

  test("is the machine's own unless --platform names it", () => {
    expect(parseBundleArgs([], "x64")).toEqual({
      platform: "linux-x64",
      buildId: undefined,
      way: undefined,
    });
    expect(parseBundleArgs([], "arm64")).toEqual({
      platform: "linux-arm64",
      buildId: undefined,
      way: undefined,
    });
    const all = ["--platform", "linux-arm64", "--build", "abc", "--way", "packed"];
    expect(parseBundleArgs(all, "arm64")).toEqual({
      platform: "linux-arm64",
      buildId: "abc",
      way: "packed",
    });
  });

  test("Windows is built on Linux x64, where nothing of it runs", () => {
    expect(parseBundleArgs(["--platform", "win32-x64", "--build", "abc"], "x64")).toEqual({
      platform: "win32-x64",
      buildId: "abc",
      way: undefined,
    });
    expect(bundleDir("win32-x64")).toBe(
      join(checkoutRoot, "apps", "server", "dist", "bundle", "win32-x64"),
    );
  });

  test("another machine's platform is refused, because its parts must run where they are built", () => {
    expect(parseBundleArgs(["--platform", "linux-arm64"], "x64")).toBe(
      "This machine builds only linux-x64: the native packages and the bundle check must run on the CPU they are for",
    );
    expect(parseBundleArgs(["--platform", "linux-x64"], "arm64")).toContain(
      "This machine builds only linux-arm64",
    );
  });

  test.each([
    [["--platform", "linux-ia32"], "x64", "The platform is linux-x64, linux-arm64 or win32-x64"],
    [["--platform", "win32-x64"], "arm64", "win32-x64 is built on linux-x64, and this machine is"],
    [
      ["--platform", "win32-x64", "--way", "packed"],
      "x64",
      "A bundle for win32-x64 holds no program",
    ],
    [["--build", "a b"], "x64", "The build id is"],
    [["--other"], "x64", "--other"],
    [["extra"], "x64", "extra"],
  ])("the command line %j on %s is refused", (args, arch, message) => {
    expect(parseBundleArgs(args, arch)).toContain(message);
  });
});

describe("the modules only tests use", () => {
  const src = "/repo/apps/server/src";

  test.each([
    "server.test.ts",
    "dictation/test-dictation.ts",
    "dictation/engine-test-support.ts",
    "read-aloud/fake-voice.ts",
    "claude-code-stand-in-scripts.ts",
  ])("%s is one", (path) => {
    expect(testModules([`${src}/${path}`], [src])).toEqual([`${src}/${path}`]);
  });

  test.each(["latest-version.ts", "attest.ts"])("%s is not", (path) => {
    expect(testModules([`${src}/${path}`], [src])).toEqual([]);
  });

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
    { fileName: "voice-program.js", type: "chunk", isEntry: true, moduleIds: [] },
    { fileName: "pi-extension.js", type: "chunk", isEntry: true, moduleIds: [] },
    { fileName: "host-main.js", type: "chunk", isEntry: true, moduleIds: [] },
    { fileName: "desktop-program.js", type: "chunk", isEntry: true, moduleIds: [] },
    { fileName: "search-program.js", type: "chunk", isEntry: true, moduleIds: [] },
    { fileName: "claude-cli-program.js", type: "chunk", isEntry: true, moduleIds: [] },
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

  test("the build fails when the entry is built anywhere but lib/main.js", () => {
    const [main, ...programs] = entries as [BuiltFile, ...BuiltFile[]];
    expect(libProblem([{ ...main, fileName: "bin/main.js" }, ...programs], [src])).toBe(
      "bin/main.js is built into a folder of lib",
    );
    expect(libProblem([{ ...main, fileName: "index.js" }, ...programs], [src])).toBe(
      "lib/main.js is not built",
    );
  });
});

test("the server build refuses an invalid shipped price table", async () => {
  put(root, { "apps/server/src/usage/prices.json": "{}" });
  await expect(buildLib(root, join(root, "lib"), "x64")).rejects.toThrow(
    "The model price table is missing, too large or invalid.",
  );
});

test("the files the server never loads are documentation, native sources, types and maps", () => {
  for (const path of [
    "README.md",
    "CHANGELOG.markdown",
    "doc/index.html",
    "docs/a.js",
    "vendor/node-api-headers/LICENSE",
    "lib/include/x.js",
    "node-pty/third_party/x.js",
    "index.d.ts",
    "dist/esm/index.d.mts",
    "lib/inference-session.ts",
    "lib/index.js.map",
    "src/a.cc",
    "src/a.h",
    "src/a.hpp",
    "src/primitives.inc",
    "src/abi/x64sysv_asm.S",
    "src/abi/x64win_asm.asm",
    "src/uv.def",
    "binding.gyp",
    "src/koffi/CMakeLists.txt",
  ])
    expect(isUnloaded(path), path).toBe(true);
  for (const path of [
    "index.js",
    "src/koffi/index.cjs",
    "lib/a.mjs",
    "bin/napi-v6/linux/x64/onnxruntime_binding.node",
    "libggml-cpu-zen4.so",
    "package.json",
    "LICENSE.md",
    "licenses/LICENSE.ggml",
    "NOTICE.md",
  ])
    expect(isUnloaded(path), path).toBe(false);
});

test("stripping keeps a program that runs, and a file that is not a program fails", async () => {
  const program = join(root, "true");
  copyFileSync("/usr/bin/true", program);
  await stripProgram(program);
  expect(() => execFileSync(program)).not.toThrow();
  put(root, { script: "#!/bin/sh\n" });
  await expect(stripProgram(join(root, "script"))).rejects.toThrow();
}, 60_000);

test("the bundle names the program for guests of its release, so that only that one is fetched", async () => {
  const packed = gzipSync("the program");
  put(root, { "way/whaleshark-guest-way-1.2.3-linux-x64.gz": packed });
  writeWayList(join(root, "way"), "1.2.3", "linux-x64", root);
  const list = wayListSchema.parse(JSON.parse(readFileSync(join(root, wayListName), "utf8")));
  const asked: string[] = [];
  const source = releasedWay(join(root, "kept"), list, (url) => {
    asked.push(url);
    return Promise.resolve(new Response(packed));
  });
  const program = await source.fetch(new AbortController().signal);
  expect(readFileSync(program, "utf8")).toBe("the program");
  expect(asked).toEqual([expect.stringContaining("whaleshark-guest-way-1.2.3-linux-x64.gz")]);
  const missing = () => writeWayList(join(root, "way"), "1.2.4", "linux-x64", root);
  expect(missing).toThrow("ENOENT");
});

describe("the kept packages", () => {
  function makeStore(): { server: string } {
    const server = join(root, "srv");
    put(server, { "package.json": "{}" });
    put(join(root, "store", "a", "node_modules", "a"), {
      "package.json": '{"name":"a"}',
      "index.js": "a",
      "index.d.ts": "types",
      "index.js.map": "map",
      "README.md": "readme",
      "LICENSE.md": "licence",
      "doc/guide.html": "guide",
      "src/a.cc": "source",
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
    expect(files("a")).toEqual(["LICENSE.md", "index.js", "package.json", "sub", "sub/x.js"]);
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

  test("the real ones for x64 are all found", () => {
    const into = join(root, "out");
    copyKeptPackages(keptPackages("x64"), join(checkoutRoot, "apps", "server"), into);
    for (const entry of keptPackages("x64")) {
      expect(existsSync(join(into, "node_modules", entry.name, "package.json"))).toBe(true);
    }
    expect(existsSync(join(into, "node_modules", "@koromix", "koffi-linux-x64", "musl_x64"))).toBe(
      false,
    );
    expect(existsSync(join(into, "node_modules", "@koromix", "koffi-linux-x64", "linux_x64"))).toBe(
      true,
    );
    expect(readdirSync(join(into, "node_modules", "node-pty", "prebuilds"))).toEqual(["linux-x64"]);
    const onnx = join(into, "node_modules", "onnxruntime-node", "bin", "napi-v6", "linux", "x64");
    expect(readdirSync(onnx)).toEqual(["onnxruntime_binding.node"]);
    expect(existsSync(join(into, "node_modules", "koffi", "src", "koffi", "index.cjs"))).toBe(true);
    expect(readdirSync(join(into, "node_modules", "koffi")).sort()).toEqual([
      "LICENSE.txt",
      "cnoke.cjs",
      "index.cjs",
      "index.js",
      "indirect.cjs",
      "indirect.js",
      "package.json",
      "src",
    ]);
  });

  test("for arm64 are the arm64 platform packages, and node-pty keeps only its arm64 prebuild", () => {
    const x64 = keptPackages("x64");
    const arm64 = keptPackages("arm64");
    expect(arm64.map((entry) => entry.name)).toEqual([
      "transcribe-cpp",
      "koffi",
      "@koromix/koffi-linux-arm64",
      "@transcribe-cpp/linux-arm64-cpu-vulkan",
      "onnxruntime-node",
      "onnxruntime-common",
      "node-pty",
      "@xterm/headless",
      "@xterm/addon-serialize",
    ]);
    expect(arm64.find((entry) => entry.name === "@koromix/koffi-linux-arm64")?.skip).toEqual([
      "musl_arm64",
    ]);
    const prebuilds = (list: typeof x64) =>
      list
        .find((entry) => entry.name === "node-pty")
        ?.skip?.filter((path) => path.startsWith("prebuilds/"));
    expect(prebuilds(arm64)).toContain("prebuilds/linux-x64");
    expect(prebuilds(arm64)).not.toContain("prebuilds/linux-arm64");
    expect(prebuilds(x64)).toContain("prebuilds/linux-arm64");
    expect(prebuilds(x64)).not.toContain("prebuilds/linux-x64");
    expect(prebuilds(arm64)).toHaveLength(5);
  });
});

describe("the manifest", () => {
  const fields = {
    version: "1.2.3",
    arch: "x64" as const,
    node: "26.15.1",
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

  test("names the arch it is given and the newest migration's schema number", () => {
    put(root, { "lib/main.js": "main" });
    const manifest = writeManifest(root, { ...fields, arch: "arm64" });
    expect(manifest.arch).toBe("arm64");
    expect(manifest.database).toBe(latestVersion(migrations));
    expect(readManifest(root).database).toBe(latestVersion(migrations));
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

  function partsIn(cacheDir: string) {
    const file = "usr/lib/x86_64-linux-gnu/libatomic.so.1.2.0";
    const patched = join(root, "patched");
    put(join(root, "library"), { [file]: "The library" });
    put(join(root, "patchelf"), {
      "bin/patchelf": `#!/bin/sh\nprintf '%s\\n' "$1 $2" > '${patched}'\ncat "$3" >> '${patched}'\n`,
    });
    chmodSync(join(root, "patchelf/bin/patchelf"), 0o755);
    mkdirSync(cacheDir, { recursive: true });
    const data = join(root, "data.tar.xz");
    execFileSync("tar", ["-cJf", data, "-C", join(root, "library"), "."]);
    writeFileSync(join(cacheDir, "deb"), debPackage([["data.tar.xz", readFileSync(data)]]));
    writeFileSync(join(cacheDir, "video"), "The program for Android");
    const archive = join(cacheDir, "patchelf.tar.gz");
    execFileSync("tar", ["-czf", archive, "-C", join(root, "patchelf"), "."]);
    const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
    return {
      patched,
      library: {
        url: "https://snapshot.debian.org/file/deb",
        sha256: sha256(join(cacheDir, "deb")),
        file,
      },
      patchelf: { url: "https://github.com/patchelf.tar.gz", sha256: sha256(archive) },
      videoProgram: { url: "https://github.com/video", sha256: sha256(join(cacheDir, "video")) },
    };
  }

  test("holds exactly Node, its library, the licences, lib with its programs beside each other, the kept packages, package.json and the manifest", async () => {
    const cacheDir = join(root, "cache");
    const outDir = join(root, "dist", "bundle", "linux-x64");
    const node = runtimeIn(cacheDir);
    const { patched, library, patchelf, videoProgram } = partsIn(cacheDir);
    const stripped: string[] = [];
    const packed: PackOptions[] = [];
    const packedPath = join(root, "dist", "bundle", "packed.tar.gz");
    const ownVersion = bundleVersion(serverVersion, "abc123");
    put(root, {
      [`way/whaleshark-guest-way-${ownVersion}-linux-x64.gz`]: gzipSync("the program"),
    });
    const result = await buildServerBundle({
      checkout: checkoutRoot,
      outDir,
      platform: "linux-x64",
      buildId: "abc123",
      way: join(root, "way"),
      node,
      library,
      patchelf,
      videoProgram,
      cacheDir,
      strip: (path) => {
        stripped.push(readFileSync(path, "utf8"));
        return Promise.resolve();
      },
      pack: (options) => {
        packed.push(options);
        return Promise.resolve(packedPath);
      },
    });
    expect(stripped).toEqual(["#!/bin/sh\necho v1.2.3\n"]);
    expect(result.version).toMatch(/^\d+\.\d+\.\d+\+abc123$/);
    expect(readdirSync(outDir).sort()).toEqual([
      "NODE-LICENSE",
      "NOTICES.txt",
      "bundle.json",
      "guest",
      "guest-way.json",
      "lib",
      "libatomic.so.1",
      "node",
      "node_modules",
      "package.json",
      "scrcpy-server",
      "whaleshark",
    ]);
    expect(readFileSync(join(outDir, "scrcpy-server"), "utf8")).toBe("The program for Android");
    expect(readdirSync(join(outDir, "guest")).sort()).toEqual(Object.keys(programFiles).sort());
    expect(JSON.parse(readFileSync(join(outDir, "guest-way.json"), "utf8"))).toMatchObject({
      version: ownVersion,
      program: { size: "the program".length },
    });
    expect(packed).toEqual([
      { bundleDir: outDir, version: result.version, arch: "x64", mtime: expect.any(Number) },
    ]);
    expect(result.tarball).toBe(packedPath);
    expect(readdirSync(join(root, "dist", "bundle"))).toEqual(["linux-x64"]);
    const notices = readFileSync(join(outDir, "NOTICES.txt"), "utf8");
    const { version: metaphone } = JSON.parse(
      readFileSync(
        join(checkoutRoot, "apps/server/node_modules/double-metaphone/package.json"),
        "utf8",
      ),
    ) as { version: string };
    expect(notices).toContain(`double-metaphone ${metaphone}\nLicence: MIT`);
    expect(notices).not.toContain("linux-arm64");
    expect(statSync(join(outDir, "node")).mode & 0o777).toBe(0o755);
    expect(statSync(join(outDir, "whaleshark")).mode & 0o777).toBe(0o755);
    expect(statSync(join(outDir, "NODE-LICENSE")).mode & 0o777).toBe(0o644);
    expect(readFileSync(join(outDir, "NODE-LICENSE"), "utf8")).toBe("The licence");
    expect(readFileSync(join(outDir, "libatomic.so.1"), "utf8")).toBe("The library");
    expect(statSync(join(outDir, "libatomic.so.1")).mode & 0o777).toBe(0o644);
    expect(readFileSync(patched, "utf8")).toBe("--set-rpath $ORIGIN\n#!/bin/sh\necho v1.2.3\n");
    expect(notices).toContain("GCC RUNTIME LIBRARY EXCEPTION");
    expect(JSON.parse(readFileSync(join(outDir, "package.json"), "utf8"))).toEqual({
      name: "whaleshark-server",
      version: result.version,
      type: "module",
      private: true,
    });
    put(root, { "echo-node": '#!/bin/sh\nprintf "%s|" "$0" "$@"\n' });
    const launched = join(root, "a folder");
    mkdirSync(launched);
    copyFileSync(join(root, "echo-node"), join(launched, "node"));
    chmodSync(join(launched, "node"), 0o755);
    copyFileSync(join(outDir, "whaleshark"), join(launched, "whaleshark"));
    symlinkSync(launched, join(root, "current"));
    expect(
      execFileSync("current/whaleshark", ["record", "show", "a b"], {
        cwd: root,
        encoding: "utf8",
      }),
    ).toBe(
      [
        `${realpathSync(launched)}/node`,
        "--disable-sigusr1",
        `${realpathSync(launched)}/lib/main.js`,
        "record",
        "show",
        "a b",
        "",
      ].join("|"),
    );
    const manifest = readManifest(outDir);
    expect(manifest).toMatchObject({
      version: result.version,
      arch: "x64",
      node: version,
      protocol: protocolMajor,
      database: latestVersion(migrations),
      entry: "lib/main.js",
    });
    expect(verifyBundle(outDir, manifest)).toBeUndefined();
    expect(readdirSync(join(outDir, "node_modules")).sort()).toEqual([
      "@koromix",
      "@transcribe-cpp",
      "@xterm",
      "koffi",
      "node-pty",
      "onnxruntime-common",
      "onnxruntime-node",
      "transcribe-cpp",
    ]);
    expect(readdirSync(join(outDir, "node_modules", "node-pty", "prebuilds"))).toEqual([
      "linux-x64",
    ]);
    expect(readdirSync(join(outDir, "node_modules", "onnxruntime-node", "bin", "napi-v6"))).toEqual(
      ["linux"],
    );
    expect(
      readdirSync(join(outDir, "node_modules", "onnxruntime-node", "bin", "napi-v6", "linux")),
    ).toEqual(["x64"]);

    const lib = join(outDir, "lib");
    const names = readdirSync(lib);
    expect(names).toContain("main.js");
    expect(names).toContain("engine-program.js");
    expect(names).toContain("host-main.js");
    expect(names).toContain("voice-program.js");
    await checkPiExtension(join(lib, "pi-extension.js"), root);
    expect(names.every((name) => name.endsWith(".js"))).toBe(true);
    const code = names.map((name) => readFileSync(join(lib, name), "utf8")).join("\n");
    expect(code).toContain("The fake speech backend is not part of the server bundle");
    expect(code).toContain("The fake voice is not part of the server bundle");
    expect(code).not.toContain("fake-1.0.0");
    expect(code).not.toContain("scripted stand-in");
    const backend = names.find((entry) => entry.startsWith("real-backend-")) ?? "";
    expect(readFileSync(join(lib, backend), "utf8")).toContain('from "transcribe-cpp"');
  }, 60_000);

  test("a bundle over the size limit fails and leaves the old output and no temporary folder", async () => {
    const cacheDir = join(root, "cache");
    const outDir = join(root, "dist", "bundle", "linux-x64");
    put(outDir, { "old.txt": "old" });
    const node = runtimeIn(cacheDir);
    const { library, patchelf, videoProgram } = partsIn(cacheDir);
    await expect(
      buildServerBundle({
        checkout: checkoutRoot,
        outDir,
        platform: "linux-x64",
        node,
        library,
        patchelf,
        videoProgram,
        cacheDir,
        maxBytes: 1000,
        strip: () => Promise.resolve(),
      }),
    ).rejects.toThrow("over the limit of 1000");
    expect(readdirSync(join(root, "dist", "bundle"))).toEqual(["linux-x64"]);
    expect(readdirSync(outDir)).toEqual(["old.txt"]);
  }, 60_000);

  test("a Node archive with another SHA-256 fails the build before anything is read from it", async () => {
    const cacheDir = join(root, "cache");
    const outDir = join(root, "dist", "bundle", "linux-x64");
    const node = { ...runtimeIn(cacheDir), sha256: "0".repeat(64) };
    const { library, patchelf, videoProgram } = partsIn(cacheDir);
    await expect(
      buildServerBundle({
        checkout: checkoutRoot,
        outDir,
        platform: "linux-x64",
        node,
        library,
        patchelf,
        videoProgram,
        cacheDir,
      }),
    ).rejects.toThrow("not the pinned");
    expect(readdirSync(join(root, "dist", "bundle"))).toEqual([]);
  }, 60_000);

  test("for Windows holds node.exe, the launcher, the Windows files of the kept packages and nothing of Linux, and passes the check that runs nothing", async () => {
    const cacheDir = join(root, "cache");
    const outDir = join(root, "dist", "bundle", "win32-x64");
    const { videoProgram } = partsIn(cacheDir);
    const archive = join(cacheDir, `node-v${version}-win-x64.zip`);
    const program = peFile();
    writeFileSync(
      archive,
      zipFile({
        [`node-v${version}-win-x64/node.exe`]: program,
        [`node-v${version}-win-x64/npm.cmd`]: "npm",
        [`node-v${version}-win-x64/LICENSE`]: licenceText("node.txt"),
      }),
    );
    const node = {
      version,
      url: `https://nodejs.org/dist/v${version}/node-v${version}-win-x64.zip`,
      sha256: createHash("sha256").update(readFileSync(archive)).digest("hex"),
    };
    const contents: Record<string, Record<string, string | Buffer>> = {
      "@koromix/koffi-win32-x64": {
        "package.json": '{"name":"@koromix/koffi-win32-x64","version":"1.0.0","license":"MIT"}',
        "win32_x64/koffi.node": peFile(),
        "win32_x64/koffi.lib": "for linking",
      },
      "@transcribe-cpp/win32-x64-cpu-vulkan": {
        "package.json":
          '{"name":"@transcribe-cpp/win32-x64-cpu-vulkan","version":"1.0.0","license":"MIT"}',
        "transcribe.dll": peFile({ imports: ["KERNEL32.dll", "VCRUNTIME140.dll"] }),
        "ggml.dll": peFile(),
        "ggml-base.dll": peFile(),
      },
    };
    const fetched: LockedPackage[] = [];
    const result = await buildServerBundle({
      checkout: checkoutRoot,
      outDir,
      platform: "win32-x64",
      buildId: "abc123",
      node,
      videoProgram,
      cacheDir,
      fetchPackage: (locked) => {
        fetched.push(locked);
        const folder = join(root, "packages", String(fetched.length));
        put(join(folder, "package"), contents[locked.name] ?? {});
        execFileSync("tar", ["-czf", join(folder, "p.tgz"), "-C", folder, "package"]);
        return Promise.resolve(join(folder, "p.tgz"));
      },
      strip: () => Promise.reject(new Error("nothing of a Windows bundle is stripped")),
    });
    const lockfile = readFileSync(join(checkoutRoot, "pnpm-lock.yaml"), "utf8");
    expect(fetched.map(({ name }) => name)).toEqual(Object.keys(contents));
    for (const { name, version: locked, sha512 } of fetched)
      expect(lockedPackage(lockfile, name, locked).sha512).toBe(sha512);
    expect(readdirSync(outDir).sort()).toEqual([
      "NODE-LICENSE",
      "NOTICES.txt",
      "bundle.json",
      "guest",
      "lib",
      "node.exe",
      "node_modules",
      "package.json",
      "scrcpy-server",
      "whaleshark-server.cmd",
    ]);
    expect(readFileSync(join(outDir, "node.exe")).equals(program)).toBe(true);
    expect(readFileSync(join(outDir, "whaleshark-server.cmd"), "latin1")).toBe(windowsLauncherText);
    const modules = join(outDir, "node_modules");
    expect(readdirSync(join(modules, "node-pty", "prebuilds"))).toEqual(["win32-x64"]);
    expect(readdirSync(join(modules, "node-pty", "prebuilds", "win32-x64")).sort()).toEqual([
      "conpty",
      "conpty.node",
      "conpty_console_list.node",
    ]);
    expect(readdirSync(join(modules, "onnxruntime-node", "bin", "napi-v6"))).toEqual(["win32"]);
    expect(readdirSync(join(modules, "onnxruntime-node", "bin", "napi-v6", "win32"))).toEqual([
      "x64",
    ]);
    expect(readdirSync(join(modules, "@koromix"))).toEqual(["koffi-win32-x64"]);
    expect(readdirSync(join(modules, "@koromix", "koffi-win32-x64", "win32_x64"))).toEqual([
      "koffi.node",
    ]);
    expect(readdirSync(join(modules, "@transcribe-cpp"))).toEqual(["win32-x64-cpu-vulkan"]);
    const manifest = readManifest(outDir, "win32");
    expect(manifest).toMatchObject({
      version: result.version,
      platform: "win32",
      arch: "x64",
      node: version,
      entry: "lib/main.js",
    });
    expect(verifyBundle(outDir, manifest)).toBeUndefined();
    const notices = readFileSync(join(outDir, "NOTICES.txt"), "utf8");
    expect(notices).toContain("Microsoft Visual C++ v14 Redistributable for x64");
    expect(notices).toContain("  node_modules/@transcribe-cpp/win32-x64-cpu-vulkan/transcribe.dll");
    expect(notices).toContain("@koromix/koffi-win32-x64");
    expect(notices).not.toContain("GCC RUNTIME LIBRARY EXCEPTION");
    expect(notices).not.toContain("linux-x64");
    expect(result.tarball).toBe(
      join(root, "dist", "bundle", `whaleshark-server-${result.version}-win32-x64.tar.gz`),
    );
    const lines: string[] = [];
    await checkWindowsBundle({
      bundle: outDir,
      nodeVersion: version,
      tmpRoot: root,
      log: (line) => lines.push(line),
    });
    expect(lines).toHaveLength(7);
    writeFileSync(join(outDir, "lib", "main.js"), "changed");
    await expect(
      checkWindowsBundle({ bundle: outDir, nodeVersion: version, tmpRoot: root, log: () => {} }),
    ).rejects.toThrow("The bundle does not match its manifest");
  }, 120_000);
});
