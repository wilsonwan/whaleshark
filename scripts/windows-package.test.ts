import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  renameSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect, vi } from "vite-plus/test";
import {
  windowsBuild,
  windowsOptions,
  windowsPath,
  installerName,
  desktopRelease,
  checkInstaller,
  helperName,
  windowsArtifact,
  writeDesktopRelease,
} from "./desktop-package.ts";
import {
  checkArchive,
  checkWindowsResources,
  windowsInstaller,
  windowsSmoke,
  windowsVersion,
} from "./package-check.ts";
import { writeServerRelease } from "./server-release.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, lstatSync: vi.fn(fs.lstatSync) };
});

function folder(cleanup: (fn: () => void) => void) {
  const root = mkdtempSync(join(tmpdir(), "ws-"));
  cleanup(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("Windows builds just the client with pinned pnpm and stages an unsigned per-user installer", () => {
  const program = "C:\\Program Files (x86)\\pnpm & tools\\pnpm.exe";
  expect(windowsBuild("ci", undefined, "x64", program)).toEqual({
    program,
    args: ["--filter", "@whaleshark/web", "--filter", "@whaleshark/desktop", "build"],
  });
  expect(() => windowsBuild("ci", "list", "x64", program)).toThrow(/--build/);
  expect(() => windowsBuild(undefined, undefined, "arm64", program)).toThrow(/x64/);
  expect(() => windowsBuild(undefined, undefined, "x64", undefined)).toThrow(/pnpm/);
  const version = "0.0.1+94c8adf1867a";
  const options = windowsOptions(version);
  expect(options.toolsets.nsis).toBe("0.0.0");
  expect(options.extraMetadata).toEqual({ description: "Whaleshark", version });
  expect(options.win).toMatchObject({
    signExecutable: false,
    requestedExecutionLevel: "asInvoker",
  });
  expect(options.win.icon.endsWith(join("assets", "icon.png"))).toBe(true);
  expect(options.nsis).toMatchObject({
    oneClick: true,
    perMachine: false,
    createStartMenuShortcut: true,
    shortcutName: "Whaleshark",
    createDesktopShortcut: false,
    allowElevation: false,
    packElevateHelper: false,
  });
  const path = "x" + "🦈".repeat(16383);
  expect(windowsPath(path)).toBe(path);
  for (const other of ["", "\0", path + "x"]) expect(() => windowsPath(other)).toThrow();
});

test("the exact checked installer carries the build suffix and is a nonempty regular file within the limit", ({
  onTestFinished,
}) => {
  const root = folder(onTestFinished);
  const { build, name } = windowsArtifact("abcd".repeat(10));
  expect(build).toBe("abcdabcdabcd");
  const version =
    JSON.parse(readFileSync("apps/desktop/package.json", "utf8")).version + "+" + build;
  expect(name).toBe("Whaleshark-Setup-" + version + "-x64.exe");
  for (const bad of [undefined, "abc", "z".repeat(40), "a".repeat(41)])
    expect(() => windowsArtifact(bad)).toThrow();
  const max = "1.2.3+" + "a".repeat(58);
  expect(installerName(max)).toContain(max);
  expect(() => installerName(max + "a")).toThrow();
  const path = join(root, name);
  expect(() => windowsInstaller(root, version)).toThrow();
  expect(() => checkInstaller(root)).toThrow();
  writeFileSync(path, "");
  expect(() => windowsInstaller(root, version)).toThrow();
  writeFileSync(path, "abc");
  expect(windowsInstaller(root, version, path)).toEqual({ path, size: 3 });
  expect(checkInstaller(path, 3)).toBe(3);
  expect(() => checkInstaller(path, 2)).toThrow();
  expect(() => windowsInstaller(root, "1.0.0", path)).toThrow();
});

test("the installer accepts 160 MiB and rejects one more byte", ({ onTestFinished }) => {
  const path = join(folder(onTestFinished), "installer.exe");
  writeFileSync(path, "installer");
  const stat = lstatSync(path);
  stat.size = 160 * 1024 * 1024;
  vi.mocked(lstatSync).mockReturnValueOnce(stat);
  expect(checkInstaller(path)).toBe(stat.size);
  stat.size++;
  vi.mocked(lstatSync).mockReturnValueOnce(stat);
  expect(() => checkInstaller(path)).toThrow(/installer size/);
});

test("the helper accepts 256 MiB and rejects one more byte", async ({ onTestFinished }) => {
  const root = folder(onTestFinished);
  const resources = join(root, "resources");
  mkdirSync(resources);
  const built = join(root, helperName);
  writeFileSync(built, "helper");
  writeFileSync(join(resources, helperName), "helper");
  writeFileSync(join(resources, "app.asar"), "");
  const stat = lstatSync(built);
  stat.size = 256 * 1024 * 1024;
  vi.mocked(lstatSync).mockReturnValueOnce(stat);
  await checkWindowsResources(resources, built, "1.0.0");
  stat.size++;
  vi.mocked(lstatSync).mockReturnValueOnce(stat);
  await expect(checkWindowsResources(resources, built, "1.0.0")).rejects.toThrow(/helper size/);
});

test("Windows archive paths, contents and bounded manifest", () => {
  const files = [
    "package.json",
    "dist",
    "dist/main.cjs",
    "dist/preload.cjs",
    "web",
    "web/assets",
    "web/assets/main.js",
    "web/index.html",
  ].map((name) => "\\" + name.replaceAll("/", "\\"));
  checkArchive(files, true);
  for (const file of ["/dist/askpass.cjs", "/server", "/" + helperName, "/ssh.exe"])
    expect(() => checkArchive([...files, file], true)).toThrow();
  expect(() => checkArchive(files.slice(1), true)).toThrow();
  const manifest = {
    name: "Whaleshark",
    productName: "Whaleshark",
    version: "1.0.0+abc",
    main: "dist/main.cjs",
  };
  const extractFile = vi.fn(() => Buffer.from(JSON.stringify(manifest).padEnd(65536)));
  const read = (size?: number, unpacked = false) =>
    windowsVersion("archive", {
      listPackage: () => files,
      statFile: () => ({ size, unpacked }),
      extractFile,
    });
  for (const size of [undefined, NaN, 0, 65537]) expect(() => read(size)).toThrow();
  expect(() => read(1, true)).toThrow();
  expect(extractFile).not.toHaveBeenCalled();
  expect(read(65536)).toBe(manifest.version);
  manifest.name = "other";
  expect(() => read(65536)).toThrow();
});

test("the helper is unique, outside the archive, bounded and identical to the build output", async ({
  onTestFinished,
}) => {
  const root = folder(onTestFinished);
  const resources = join(root, "resources");
  mkdirSync(resources);
  writeFileSync(join(resources, "app.asar"), "");
  const built = join(root, helperName);
  const copy = join(resources, helperName);
  const check = () => checkWindowsResources(resources, built, "1.0.0", undefined, 4);
  writeFileSync(built, "data");
  await expect(check()).rejects.toThrow();
  writeFileSync(copy, "");
  await expect(check()).rejects.toThrow();
  writeFileSync(copy, "date");
  await expect(check()).rejects.toThrow(/changed/);
  writeFileSync(copy, "data");
  await check();
  for (const file of ["server", "ssh.exe", "askpass.cjs", "other.exe"]) {
    writeFileSync(join(resources, file), "x");
    await expect(check()).rejects.toThrow();
    rmSync(join(resources, file));
  }
  writeFileSync(copy, "extra");
  await expect(check()).rejects.toThrow();
  writeFileSync(built, "extra");
  writeFileSync(copy, "extr");
  await expect(check()).rejects.toThrow();
  renameSync(copy, join(resources, "other.exe"));
  await expect(check()).rejects.toThrow();
});

test("release metadata is validated and carried byte for byte only for release builds", async ({
  onTestFinished,
}) => {
  const root = folder(onTestFinished);
  const resources = join(root, "resources");
  mkdirSync(resources);
  const helper = join(root, helperName);
  writeFileSync(helper, "helper");
  writeFileSync(join(resources, helperName), "helper");
  writeFileSync(join(resources, "app.asar"), "");
  const version = "1.0.0";
  for (const arch of ["arm64", "x64"])
    writeFileSync(join(root, `whaleshark-server-${version}-linux-${arch}.tar.gz`), arch);
  const { path, release } = writeServerRelease([root]);
  const check = (list?: string) => checkWindowsResources(resources, helper, version, list);
  const bytes = Buffer.from((JSON.stringify(release) + "\r\n").padEnd(4096));
  writeFileSync(path, bytes);
  await expect(check(path)).rejects.toThrow();
  writeDesktopRelease(resources, desktopRelease(path, version));
  await check(path);
  await expect(check()).rejects.toThrow();
  expect(() => desktopRelease(path, "1.0.1")).toThrow(/version/);
  writeFileSync(path, JSON.stringify(release));
  await expect(check(path)).rejects.toThrow(/changed/);
  for (const invalid of ["{}", "{", JSON.stringify(release).padEnd(4097)]) {
    writeFileSync(path, invalid);
    expect(() => desktopRelease(path, version)).toThrow();
  }
  writeDesktopRelease(resources);
  await check();
});

test.each(["timeout", "crash", "failed", "passed"])(
  "only the copied client runs in an isolated profile on smoke %s",
  (mode) => {
    const output = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const run = vi.fn(() => ({
      status: mode === "passed" ? 0 : mode === "failed" ? 1 : null,
      error: mode === "timeout" ? Error("timeout") : undefined,
    }));
    const smoke = (root: string) => windowsSmoke(root, "C:\\Windows", run);
    const root = mkdtempSync(join(tmpdir(), "ws-"));
    try {
      if (mode === "passed") smoke(root);
      else expect(() => smoke(root)).toThrow(/smoke/);
      expect(output).toHaveBeenCalledWith(
        expect.stringMatching(
          mode === "passed" ? /^Launch \d+ ms/ : /^Failed during Launch \d+ ms/,
        ),
      );
      const profile = join(root, "profile");
      expect(run).toHaveBeenCalledExactlyOnceWith(
        join(root, "app", "Whaleshark.exe"),
        [
          "--smoke",
          "--smoke-user-data=" + profile,
          "--user-data-dir=" + profile,
          "--data-dir=" + join(root, "instance"),
        ],
        expect.objectContaining({
          cwd: root,
          timeout: 240_000,
          maxBuffer: 65536,
          stdio: ["ignore", "ignore", "pipe"],
          env: {
            SystemRoot: "C:\\Windows",
            WINDIR: "C:\\Windows",
            TMP: root,
            TEMP: root,
            HOME: root,
            USERPROFILE: root,
            APPDATA: root,
            LOCALAPPDATA: root,
          },
        }),
      );
    } finally {
      output.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
