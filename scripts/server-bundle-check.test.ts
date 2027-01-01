import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import type { BundleManifest } from "../apps/server/src/bundle/manifest.ts";
import { programFiles } from "../apps/server/src/guests/files.ts";
import { encodeMessage, preamble, protocolMajor } from "../packages/protocol/src/index.ts";
import { keptPackages } from "../apps/server/src/bundle/native.ts";
import { licenceText } from "./licences/entries.ts";
import { ownLicence } from "./licences/server.ts";
import {
  bundleDir,
  bundlePlatforms,
  checkoutRoot,
  machinePlatform,
  writeManifest,
} from "./server-bundle.ts";
import {
  attachOkLine,
  builtEngineProgram,
  bundleEnvironment,
  checkReleaseFile,
  checkServerBundle,
  helloThroughAttach,
  parseCheckArgs,
  pathWithoutNode,
  splitStatusLine,
} from "./server-bundle-check.ts";
import { packRelease } from "./server-tarball.ts";

const machineArch = bundlePlatforms[machinePlatform()].arch;
const otherPlatform = machineArch === "x64" ? "linux-arm64" : "linux-x64";

let root: string;
let bundle: string;
let mark: string;
const children: { child: ChildProcess; closed: Promise<unknown> }[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-sbc-"));
  bundle = join(root, "bundle");
  mark = join(root, "mark");
});
afterEach(async () => {
  for (const { child, closed } of children.splice(0)) {
    child.kill("SIGKILL");
    await closed;
  }
  rmSync(root, { recursive: true, force: true });
});

function put(base: string, files: Record<string, string | Buffer>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), content, { mode: path === "node" ? 0o755 : 0o644 });
  }
}

const notices = [
  ownLicence(checkoutRoot),
  ...keptPackages(machineArch).map(({ name }) => name),
  licenceText("libatomic.txt"),
  licenceText("scrcpy.txt"),
].join("\n");

async function standInBundle(
  printed: string,
  extra: Record<string, string | Buffer> = {},
): Promise<BundleManifest> {
  put(bundle, {
    node: `#!/bin/sh\necho "$@" >> '${mark}'\nif [ "$1" = --version ]; then echo ${printed}; exit 0; fi\necho "stand-in failure" >&2\nexit 3\n`,
    "NODE-LICENSE": licenceText("node.txt"),
    "NOTICES.txt": notices,
    "scrcpy-server": "a program for Android",
    "package.json": "{}",
    ...Object.fromEntries(Object.keys(programFiles).map((name) => [`guest/${name}`, name])),
    "lib/main.js": "export {};",
    "lib/engine-program.js": "export {};",
    ...extra,
  });
  const manifest = writeManifest(bundle, {
    version: "0.0.1",
    arch: machineArch,
    node: "26.15.1",
    protocol: protocolMajor,
    entry: "lib/main.js",
  });
  await packRelease({ bundleDir: bundle, version: "0.0.1", arch: machineArch, mtime: 1 });
  return manifest;
}

const check = (maxBytes?: number) => {
  const lines: string[] = [];
  const done = checkServerBundle({
    bundle,
    log: (line) => lines.push(line),
    nodeVersion: "26.15.1",
    tmpRoot: root,
    maxBytes,
  });
  return { done, lines };
};

const leftovers = () => readdirSync(root).filter((name) => name.startsWith("wsb-"));

test.each([
  ["a package without a notice", { "NOTICES.txt": notices.replace("koffi\n", "\n") }, "koffi"],
  [
    "a library without its licence",
    { "NOTICES.txt": notices.replace(licenceText("libatomic.txt"), "") },
    "libatomic.so.1",
  ],
  [
    "the program for Android devices without its licence",
    { "NOTICES.txt": notices.replace(licenceText("scrcpy.txt"), "") },
    "scrcpy-server",
  ],
  ["another licence of Node", { "NODE-LICENSE": "MIT" }, "node.txt"],
])("%s fails before any bundle program runs", async (_name, files, named) => {
  await standInBundle("v26.15.1", files);
  await expect(check().done).rejects.toThrow(named);
  expect(readdirSync(root)).not.toContain("mark");
});

test("a bundle for another CPU fails before any program of the bundle runs", async () => {
  await standInBundle("v26.15.1");
  const done = checkServerBundle({
    bundle,
    log: () => {},
    nodeVersion: "26.15.1",
    tmpRoot: root,
    platform: otherPlatform,
  });
  await expect(done).rejects.toThrow(
    `The bundle is for ${machineArch}, and this machine is ${bundlePlatforms[otherPlatform].arch}`,
  );
  expect(readdirSync(root)).not.toContain("mark");
  expect(leftovers()).toEqual([]);
});

test("a bundle with no release file beside it fails before any program of the bundle runs", async () => {
  await standInBundle("v26.15.1");
  rmSync(join(root, `whaleshark-server-0.0.1-linux-${machineArch}.tar.gz`));
  await expect(check().done).rejects.toThrow(
    `There is no release file whaleshark-server-0.0.1-linux-${machineArch}.tar.gz beside the bundle`,
  );
  expect(readdirSync(root)).not.toContain("mark");
  expect(leftovers()).toEqual([]);
});

test("the bundle is the machine's own under apps/server/dist unless another is named", () => {
  const x64 = { bundle: bundleDir("linux-x64"), platform: "linux-x64" };
  expect(parseCheckArgs([], "x64")).toEqual(x64);
  expect(parseCheckArgs([], "arm64")).toEqual({
    bundle: bundleDir("linux-arm64"),
    platform: "linux-arm64",
  });
  expect(parseCheckArgs([], "ia32")).toContain("this machine is ia32");
  expect(parseCheckArgs(["--bundle", "/x/y"], "x64")).toEqual({ ...x64, bundle: "/x/y" });
  expect(parseCheckArgs(["--platform", "win32-x64"], "x64")).toEqual({
    bundle: bundleDir("win32-x64"),
    platform: "win32-x64",
  });
  expect(parseCheckArgs(["--platform", "linux-arm64"], "x64")).toBe(
    "This machine checks only linux-x64 by running it",
  );
  expect(parseCheckArgs(["--platform", "other"], "x64")).toContain("The platform is");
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
  await standInBundle("v26.15.1");
  writeFileSync(join(bundle, "lib", "main.js"), "export const changed = true;");
  const { done } = check();
  await expect(done).rejects.toThrow(/lib\/main\.js.*(SHA-256|bytes)/);
  expect(leftovers()).toEqual([]);
  expect(readdirSync(root)).not.toContain("mark");
});

test("a file the manifest does not list fails", async () => {
  await standInBundle("v26.15.1");
  writeFileSync(join(bundle, "lib", "extra.js"), "export {};");
  await expect(check().done).rejects.toThrow("lib/extra.js");
  expect(leftovers()).toEqual([]);
});

test("a file for another platform fails before any program of the bundle runs", async () => {
  const elf = Buffer.alloc(64);
  elf.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
  elf.writeUInt16LE(183, 18);
  await standInBundle("v26.15.1", { "lib/other.node": elf });
  await expect(check().done).rejects.toThrow("lib/other.node is an ELF file for machine 183");
  expect(readdirSync(root)).not.toContain("mark");
  expect(leftovers()).toEqual([]);
});

test("a bundle over the size limit fails", async () => {
  await standInBundle("v26.15.1");
  await expect(check(100).done).rejects.toThrow("over the limit of 100");
  expect(leftovers()).toEqual([]);
});

test("a node that prints another version fails, with both versions", async () => {
  await standInBundle("v1.0.0");
  const { done, lines } = check();
  await expect(done).rejects.toThrow(/"v1\.0\.0".*v26\.15\.1/);
  expect(lines.filter((line) => line.startsWith("ok:"))).toHaveLength(4);
  expect(leftovers()).toEqual([]);
});

test("a manifest that names another Node fails", async () => {
  await standInBundle("v26.15.1");
  const done = checkServerBundle({
    bundle,
    log: () => {},
    nodeVersion: "26.16.0",
    tmpRoot: root,
  });
  await expect(done).rejects.toThrow("names Node 26.15.1, not the pinned 26.16.0");
});

test("a server that ends before it listens fails with its output, and nothing is left", async () => {
  await standInBundle("v26.15.1");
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

describe("the release file", () => {
  const name = () => `whaleshark-server-0.0.1-linux-${machineArch}.tar.gz`;
  const into = () => join(root, "unpacked");

  test("unpacks to one folder whose manifest and files are the bundle's", async () => {
    const manifest = await standInBundle("v26.15.1");
    expect(await checkReleaseFile(bundle, manifest, into())).toBe(join(root, name()));
    expect(readdirSync(into())).toEqual([name().slice(0, -".tar.gz".length)]);
  });

  test("a link in place of the release file fails", async () => {
    const manifest = await standInBundle("v26.15.1");
    rmSync(join(root, name()));
    symlinkSync(join(root, "elsewhere.tar.gz"), join(root, name()));
    await expect(checkReleaseFile(bundle, manifest, into())).rejects.toThrow(
      `There is no release file ${name()}`,
    );
  });

  test("a folder in place of the release file fails", async () => {
    const manifest = await standInBundle("v26.15.1");
    rmSync(join(root, name()));
    mkdirSync(join(root, name()));
    await expect(checkReleaseFile(bundle, manifest, into())).rejects.toThrow(
      `There is no release file ${name()}`,
    );
  });

  test("a release file over the limit fails before it is unpacked", async () => {
    const manifest = await standInBundle("v26.15.1");
    await expect(checkReleaseFile(bundle, manifest, into(), 10)).rejects.toThrow(
      "over the limit of 10",
    );
    expect(readdirSync(root)).not.toContain("unpacked");
  });

  test("a release file of another build of the version fails", async () => {
    const manifest = await standInBundle("v26.15.1");
    writeFileSync(join(bundle, "lib", "main.js"), "export const changed = true;");
    rmSync(join(bundle, "bundle.json"));
    const changed = writeManifest(bundle, {
      version: "0.0.1",
      arch: machineArch,
      node: "26.15.1",
      protocol: protocolMajor,
      entry: "lib/main.js",
    });
    expect(changed).not.toEqual(manifest);
    await expect(checkReleaseFile(bundle, changed, into())).rejects.toThrow(
      `The manifest in the release file ${name()} is not the bundle's`,
    );
  });

  test("a release file whose files do not match its manifest fails", async () => {
    const manifest = await standInBundle("v26.15.1");
    writeFileSync(join(bundle, "lib", "main.js"), "export const changed = true;");
    await packRelease({ bundleDir: bundle, version: "0.0.1", arch: machineArch, mtime: 1 });
    await expect(checkReleaseFile(bundle, manifest, into())).rejects.toThrow(
      /does not match its manifest: "lib\/main\.js"/,
    );
  });

  test("a release file whose folder has another name fails", async () => {
    const manifest = await standInBundle("v26.15.1");
    const other = await packRelease({
      bundleDir: bundle,
      version: "0.0.2",
      arch: machineArch,
      mtime: 1,
    });
    renameSync(other, join(root, name()));
    await expect(checkReleaseFile(bundle, manifest, into())).rejects.toThrow(
      `does not hold exactly the one folder whaleshark-server-0.0.1-linux-${machineArch}`,
    );
  });

  test("a file that is not a tarball fails", async () => {
    const manifest = await standInBundle("v26.15.1");
    writeFileSync(join(root, name()), "not a tarball");
    await expect(checkReleaseFile(bundle, manifest, into())).rejects.toThrow("does not unpack");
  });
});

describe("speaking through attach", () => {
  const serverHello = {
    type: "hello" as const,
    protocol: protocolMajor,
    features: [],
    app: { name: "whaleshark-server", version: "0.0.1" },
  };

  function standInAttach(script: string): ChildProcess {
    const reply = join(root, "reply");
    writeFileSync(reply, Buffer.concat([preamble, encodeMessage(serverHello)]));
    const child = spawn("sh", ["-c", script, "sh", reply], { stdio: ["pipe", "pipe", "pipe"] });
    children.push({ child, closed: once(child, "close") });
    return child;
  }

  test("the status line is split from the bytes after it, and only once it has ended", () => {
    expect(splitStatusLine(Buffer.from("WHALESHARK-ATTACH 1 ok"))).toBeUndefined();
    const split = splitStatusLine(Buffer.from("WHALESHARK-ATTACH 1 ok\nWHALESHARK\nmore\n"));
    expect(split?.line).toBe(attachOkLine);
    expect(split?.rest.toString()).toBe("WHALESHARK\nmore\n");
  });

  test("a status line over 256 bytes fails, with or without its end", () => {
    expect(splitStatusLine(Buffer.from(`${"a".repeat(256)}\n`))?.line).toHaveLength(256);
    expect(splitStatusLine(Buffer.alloc(256, "a"))).toBeUndefined();
    expect(() => splitStatusLine(Buffer.from(`${"a".repeat(257)}\n`))).toThrow(
      "more than 256 bytes before a line end",
    );
    expect(() => splitStatusLine(Buffer.alloc(257, "a"))).toThrow("more than 256 bytes");
  });

  test("the server's hello comes back after the ok line, and attach ends with 0 when its input ends", async () => {
    const attach = standInAttach(`printf '${attachOkLine}\\n'; cat "$1"; cat >/dev/null`);
    expect(await helloThroughAttach(attach, 30_000)).toEqual(serverHello);
  });

  test("a line other than the ok line fails, naming it and what attach wrote to standard error", async () => {
    const attach = standInAttach(
      "printf 'WHALESHARK-ATTACH 1 not-running\\n'; echo 'No server answers' >&2; exit 9",
    );
    await expect(helloThroughAttach(attach, 30_000)).rejects.toThrow(
      /attach wrote "WHALESHARK-ATTACH 1 not-running", not WHALESHARK-ATTACH 1 ok: .*No server answers/,
    );
  });

  test("output with no line end fails once it passes the limit", async () => {
    const attach = standInAttach("head -c 100000 /dev/zero; cat >/dev/null");
    await expect(helloThroughAttach(attach, 30_000)).rejects.toThrow("more than 256 bytes");
  });

  test("an attach that ends before its status line fails", async () => {
    const attach = standInAttach("exit 4");
    await expect(helloThroughAttach(attach, 30_000)).rejects.toThrow(
      "attach ended before its status line",
    );
  });

  test("an attach that ends with another code after its input ends fails", async () => {
    const attach = standInAttach(`printf '${attachOkLine}\\n'; cat "$1"; cat >/dev/null; exit 3`);
    await expect(helloThroughAttach(attach, 30_000)).rejects.toThrow(
      "attach ended with 3 after its input ended",
    );
  });
});
