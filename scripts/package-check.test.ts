import { execFileSync } from "node:child_process";
import { testSignature } from "./test-release-signature.ts";
import { writeServerRelease } from "./server-release.ts";
import {
  existsSync,
  readFileSync,
  readdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { writeManifest } from "./server-bundle.ts";
import {
  checkSize,
  helperName,
  ownBuild,
  packageDesktop,
  serverArgs,
  writeDesktopRelease,
  desktopRelease,
} from "./desktop-package.ts";
import {
  checkArchive,
  checkWindowsResources,
  checkRelease,
  checkEntry,
  checkExtractedServer,
  newestImage,
  packageEnv,
  refusedSandbox,
} from "./package-check.ts";
import { forgetKept } from "../apps/desktop/src/update/images.ts";
import { debuggerOf, mountsOf, replaceImage } from "./package-restart-check.ts";
import { sandboxMessage } from "../apps/desktop/src/instance.ts";

test("Node loads the package check without a bundler", () => {
  const module = JSON.stringify(new URL("./package-check.ts", import.meta.url).href);
  execFileSync(process.execPath, ["--input-type=module", "-e", `await import(${module})`]);
});

test("the server of a package is built like the one of the release", () => {
  expect(serverArgs(undefined, "way")).toEqual(["bundle:server", "--way", "way"]);
  expect(serverArgs("kite", undefined)).toEqual(["bundle:server", "--build", "kite"]);
});

test("selects the newest AppImage and bounds its size", ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), "ws-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  expect(() => newestImage(root)).toThrow();
  for (const name of ["old.AppImage", "new.AppImage", "other"]) writeFileSync(join(root, name), "");
  utimesSync(join(root, "old.AppImage"), 0, 0);
  expect(newestImage(root)).toBe(join(root, "new.AppImage"));
  checkSize(256 * 1024 * 1024);
  expect(() => checkSize(256 * 1024 * 1024 + 1)).toThrow();
});
test("only the built desktop and web app belong in the archive", () => {
  const files = [
    "/package.json",
    "/dist",
    "/dist/main.cjs",
    "/dist/preload.cjs",
    "/dist/askpass.cjs",
    "/web",
    "/web/index.html",
    "/web/mcp-app.html",
    "/web/assets",
    "/web/assets/index.js",
  ];
  checkArchive(files);
  expect(() => checkArchive(files.filter((file) => file !== "/web/mcp-app.html"))).toThrow(
    /mcp-app/,
  );
  expect(() => checkArchive(files.filter((file) => file !== "/dist/askpass.cjs"))).toThrow(
    /askpass/,
  );
  expect(() => checkArchive(files.slice(1))).toThrow();
  expect(() => checkArchive([...files, "/node_modules"])).toThrow();
  checkArchive([
    ...files,
    "/web/media-worker-DgAQAdn3.js",
    "/web/assets/index.css",
    "/web/assets/inter.woff2",
    "/web/assets/antigravity-color-DgAQAdn3.svg",
    "/web/assets/favicon-DgAQAdn3.png",
    "/web/assets/icon-DgAQAdn3.png",
  ]);
  for (const asset of [
    "/web/assets/photo.png",
    "/web/assets/index.js.map",
    "/web/assets/icons/mark.svg",
    "/web/mark.svg",
    "/web/index.js",
  ])
    expect(() => checkArchive([...files, asset]), asset).toThrow("Unexpected asar entry");
});
test("the desktop command supplies the class and keeps the sandbox", () => {
  checkEntry("Exec=AppRun --class=whaleshark %U");
  for (const command of [
    "Exec=AppRun",
    "Exec=AppRun --class=whaleshark --no-sandbox",
    "Exec=AppRun --class=whaleshark-x",
  ])
    expect(() => checkEntry(command)).toThrow();
});
test("package processes inherit the display but have fresh storage and runtime folders", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "ws-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const env = packageEnv(root, {
    HOME: "/other",
    XDG_RUNTIME_DIR: "/other",
    WAYLAND_DISPLAY: "wayland-1",
    DBUS_SESSION_BUS_ADDRESS: "other",
  });
  expect(env.WAYLAND_DISPLAY).toBe("/other/wayland-1");
  expect(env.DBUS_SESSION_BUS_ADDRESS).toBeUndefined();
  for (const key of [
    "HOME",
    "XDG_RUNTIME_DIR",
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
    "XDG_DATA_HOME",
  ])
    expect(env[key]?.startsWith(root + "/")).toBe(true);
});

test("a damaged server in the extraction fails the package check", ({ onTestFinished }) => {
  const folder = mkdtempSync(join(tmpdir(), "ws-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const entry = "main.js";
  writeFileSync(join(folder, entry), "original");
  writeManifest(folder, { version: "1.0.0", arch: "x64", node: "26.15.1", protocol: 1, entry });
  expect(checkExtractedServer(folder).version).toBe("1.0.0");
  writeFileSync(join(folder, entry), "tampered");
  expect(() => checkExtractedServer(folder)).toThrow(/main.js.*SHA-256/);
});

test("a package made by hand is named after its commit, and a release or a nightly is not", ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), "ws-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  expect(ownBuild(undefined, {})).toMatch(/^[0-9a-f]{7,}$/);
  expect(ownBuild(undefined, {}, folder)).toBe("source");
  expect(ownBuild("list", {})).toBeUndefined();
  expect(ownBuild(undefined, { WHALESHARK_NIGHTLY_VERSION: "1" })).toBeUndefined();
});

test("development packages cannot carry a release list", async () => {
  await expect(packageDesktop(["--build", "abc"], "list")).rejects.toThrow(/--build/);
});

test("Linux carries the exact supplied list and checks the rebuilt tarball", ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "ws-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const resources = mkdtempSync(join(dir, "resources-"));
  const version = "1.0.0";
  for (const arch of ["x64", "arm64"])
    writeFileSync(join(dir, `whaleshark-server-1.0.0-linux-${arch}.tar.gz`), arch);
  const { path, release } = writeServerRelease([dir]);
  const check = () => checkRelease(resources, version, dir, path);
  checkRelease(resources, version + "+abc", dir);
  expect(check).toThrow();
  writeDesktopRelease(resources, version, desktopRelease(path, version));
  check();
  expect(() => checkRelease(resources, version + "+abc", dir)).toThrow(/Unexpected/);
  expect(() => checkRelease(resources, "1.0.1", dir, path)).toThrow(/version/);
  writeFileSync(path, JSON.stringify(release));
  expect(check).toThrow(/changed/);
  writeDesktopRelease(resources, version, desktopRelease(path, version));
  const wrongSize = structuredClone(release);
  wrongSize.files["linux-x64"].size++;
  writeFileSync(path, JSON.stringify(wrongSize));
  writeDesktopRelease(resources, version, desktopRelease(path, version));
  expect(check).toThrow(/tarball/);
  writeFileSync(path, JSON.stringify(release));
  writeDesktopRelease(resources, version, desktopRelease(path, version));
  for (const changed of ["x63", "longer"]) {
    writeFileSync(join(dir, release.files["linux-x64"].name), changed);
    expect(check).toThrow(/tarball/);
  }
  writeDesktopRelease(resources, version);
  checkRelease(resources, version + "+abc", dir);
});

test("both release layouts carry exactly the optional checkout key and remove stale copies", async ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "keys-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const resources = mkdtempSync(join(root, "resources-"));
  const owner = join(root, "release-key.pub");
  const key = join(resources, "release-key.pub");
  const original = testSignature(Buffer.alloc(0)).keyText.replace("\n", "\r\n");
  const version = "1.0.0";
  for (const arch of ["x64", "arm64"])
    writeFileSync(join(root, `whaleshark-server-1.0.0-linux-${arch}.tar.gz`), arch);
  const { path } = writeServerRelease([root]);
  const helper = join(root, "helper");
  writeFileSync(helper, "stub");
  writeFileSync(join(resources, helperName), "stub");
  writeFileSync(join(resources, "app.asar"), "archive");
  const pack = () => writeDesktopRelease(resources, version, desktopRelease(path, version), root);
  const linux = () => checkRelease(resources, version, root, path, root);
  const windows = () => checkWindowsResources(resources, helper, version, path, 32, root);
  pack();
  linux();
  await windows();
  for (const bad of ["bad", original.repeat(2), "x".repeat(1025)]) {
    writeFileSync(owner, bad);
    expect(pack).toThrow();
  }
  writeFileSync(owner, original);
  expect(linux).toThrow();
  await expect(windows()).rejects.toThrow();
  pack();
  expect(readFileSync(key)).toEqual(Buffer.from(original));
  linux();
  await windows();
  writeFileSync(key, original.trimEnd());
  expect(linux).toThrow();
  await expect(windows()).rejects.toThrow();
  writeDesktopRelease(resources, version, undefined, root);
  expect(existsSync(key)).toBe(false);
  pack();
  rmSync(owner);
  expect(linux).toThrow();
  await expect(windows()).rejects.toThrow();
  pack();
  expect(existsSync(key)).toBe(false);
  linux();
  await windows();
});

test("a nightly package carries the nightly key alone, and a stable one never does", async ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "keys-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const helper = join(root, "helper");
  writeFileSync(helper, "stub");
  const nightlyKey = testSignature(Buffer.alloc(0), "nightly").keyText;
  const stableKey = testSignature(Buffer.alloc(0)).keyText;
  writeFileSync(join(root, "release-key.pub"), stableKey);
  const versions = { nightly: "1.0.1-nightly.20261222.1", stable: "1.0.0" };
  function layout(version: string) {
    const resources = mkdtempSync(join(root, "resources-"));
    writeFileSync(join(resources, helperName), "stub");
    writeFileSync(join(resources, "app.asar"), "archive");
    const lists = mkdtempSync(join(root, "lists-"));
    for (const arch of ["x64", "arm64"])
      writeFileSync(join(lists, `whaleshark-server-${version}-linux-${arch}.tar.gz`), arch);
    const { path } = writeServerRelease([lists]);
    return {
      resources,
      pack: () => writeDesktopRelease(resources, version, desktopRelease(path, version), root),
      check: async () => {
        checkRelease(resources, version, lists, path, root);
        await checkWindowsResources(resources, helper, version, path, 32, root);
      },
    };
  }
  const nightly = layout(versions.nightly);
  const stable = layout(versions.stable);
  expect(nightly.pack).toThrow("Missing nightly-key.pub");
  writeFileSync(join(root, "nightly-key.pub"), stableKey);
  expect(nightly.pack).toThrow("Invalid release key line");
  writeFileSync(join(root, "nightly-key.pub"), nightlyKey);
  for (const [{ resources, pack, check }, name, key, other] of [
    [nightly, "nightly-key.pub", nightlyKey, "release-key.pub"],
    [stable, "release-key.pub", stableKey, "nightly-key.pub"],
  ] as const) {
    writeFileSync(join(resources, other), "stale");
    pack();
    expect(readFileSync(join(resources, name), "utf8")).toBe(key);
    expect(existsSync(join(resources, other))).toBe(false);
    await check();
    writeFileSync(join(resources, other), other === "nightly-key.pub" ? nightlyKey : stableKey);
    await expect(check()).rejects.toThrow("Unexpected packaged release key");
  }
});

test("the refusal to run without a sandbox counts in either output, but only with exit code 1", () => {
  const said = `${sandboxMessage}\n`;
  expect(refusedSandbox({ status: 1, stdout: "", stderr: said })).toBe(true);
  expect(refusedSandbox({ status: 1, stdout: said, stderr: "" })).toBe(true);
  for (const status of [0, 2, null])
    expect(refusedSandbox({ status, stdout: said, stderr: said })).toBe(false);
  expect(refusedSandbox({ status: 1, stdout: "", stderr: "Another error" })).toBe(false);
  expect(refusedSandbox({ status: 1, stdout: null, stderr: null })).toBe(false);
});

test("an app that runs from an AppImage is found by the name of the image", () => {
  const mounts = [
    "pin-1.AppImage /tmp/.mount_pin-1abc fuse.pin-1.AppImage ro 0 0",
    "pin-1.AppImage /tmp/.mount_pin-1def fuse.pin-1.AppImage ro 0 0",
    "pin-12.AppImage /tmp/.mount_pin-12x fuse.pin-12.AppImage ro 0 0",
    "pin-1.AppImage /elsewhere ext4 rw 0 0",
    "",
  ].join("\n");
  expect(mountsOf("pin-1.AppImage", mounts)).toEqual([
    "/tmp/.mount_pin-1abc",
    "/tmp/.mount_pin-1def",
  ]);
});

test("the debugger of an app is known by its own id, and not before the file is whole", () => {
  expect(debuggerOf("41501\n/devtools/browser/cd36daaa-8564\n")).toEqual({
    port: 41501,
    id: "cd36daaa-8564",
  });
  for (const part of ["", "41501", "41501\n/devtools/browser/"])
    expect(debuggerOf(part)).toBeUndefined();
});

test("the restart check leaves only the new image after startup cleanup", ({ onTestFinished }) => {
  const folder = mkdtempSync(join(tmpdir(), "restart-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const name = "pin.AppImage";
  const path = join(folder, name);
  const next = join(folder, ".next");
  writeFileSync(path, "old", { mode: 0o700 });
  writeFileSync(next, "new", { mode: 0o700 });
  replaceImage(folder, name, next);
  forgetKept(path, process.getuid!());
  expect(readdirSync(folder)).toEqual([name]);
  expect(readFileSync(path, "utf8")).toBe("new");
});
