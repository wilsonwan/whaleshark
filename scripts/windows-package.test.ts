import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  renameSync,
  symlinkSync,
  realpathSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect, vi } from "vite-plus/test";
import { verifyInventory } from "../apps/desktop/src/update/inventory.ts";
import {
  fromDesktop,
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
  windowsCheckRoot,
  windowsSmoke,
  windowsVersion,
} from "./package-check.ts";
import { writeServerRelease } from "./server-release.ts";
import { execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { carriedWindowsServer, tarProgram } from "./desktop-package.ts";
import { checkWindowsServer } from "./package-check.ts";
import { writeManifest } from "./server-bundle.ts";
import { peFile } from "./test-pe.ts";
import {
  windowsLauncherText,
  windowsReleaseFileName,
  windowsRequiredFiles,
} from "./windows-bundle.ts";
import { programFiles } from "../apps/server/src/guests/files.ts";
import { notePassed } from "../apps/desktop/src/smoke-timing.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, lstatSync: vi.fn(fs.lstatSync) };
});

function folder(cleanup: (fn: () => void) => void) {
  const root = mkdtempSync(join(tmpdir(), "ws-"));
  cleanup(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("Windows builds just the client with pinned pnpm and stages an unsigned per-user installer", ({
  onTestFinished,
}) => {
  const program = "C:\\Program Files (x86)\\pnpm & tools\\pnpm.exe";
  expect(windowsBuild("ci", undefined, "x64", program)).toEqual({
    program,
    args: ["--filter", "@whaleshark/web", "--filter", "@whaleshark/desktop", "build"],
  });
  expect(() => windowsBuild("ci", "list", "x64", program)).toThrow(/--build/);
  expect(() => windowsBuild(undefined, undefined, "arm64", program)).toThrow(/x64/);
  expect(() => windowsBuild(undefined, undefined, "x64", undefined)).toThrow(/pnpm/);
  const version = "0.0.1+94c8adf1867a";
  const options = windowsOptions(version, folder(onTestFinished));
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
  expect(installerName("0.0.1-nightly.20261222.1")).toBe(
    "Whaleshark-Setup-0.0.1-nightly.20261222.1-x64.exe",
  );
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

test("the installer accepts 256 MiB and rejects one more byte", ({ onTestFinished }) => {
  const path = join(folder(onTestFinished), "installer.exe");
  writeFileSync(path, "installer");
  const stat = lstatSync(path);
  stat.size = 256 * 1024 * 1024;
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
    "assets",
    "assets/icon.png",
    "web",
    "web/assets",
    "web/assets/main.js",
    "web/index.html",
    "web/mcp-app.html",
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
  for (const file of ["ssh.exe", "askpass.cjs", "other.exe"]) {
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
  writeDesktopRelease(resources, version, desktopRelease(path, version));
  await check(path);
  await expect(check()).rejects.toThrow();
  expect(() => desktopRelease(path, "1.0.1")).toThrow(/version/);
  writeFileSync(path, JSON.stringify(release));
  await expect(check(path)).rejects.toThrow(/changed/);
  for (const invalid of ["{}", "{", JSON.stringify(release).padEnd(4097)]) {
    writeFileSync(path, invalid);
    expect(() => desktopRelease(path, version)).toThrow();
  }
  writeDesktopRelease(resources, version);
  await check();
});

test.each(["timeout", "crash", "failed", "silent", "passed"])(
  "only the copied client runs in an isolated profile on smoke %s",
  (mode) => {
    const output = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const root = mkdtempSync(join(tmpdir(), "ws-"));
    const run = vi.fn(() => {
      if (mode === "passed") notePassed(join(root, "profile"));
      return {
        status: mode === "passed" || mode === "silent" ? 0 : mode === "failed" ? 1 : null,
        error: mode === "timeout" ? Error("timeout") : undefined,
      };
    });
    const smoke = (root: string) => windowsSmoke(root, "C:\\Windows", run);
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

test("the Windows check creates its copy under the canonical temporary folder", ({
  onTestFinished,
}) => {
  const parent = folder(onTestFinished);
  const temp = join(parent, "Temporary Files");
  const alias = join(parent, "TEMPOR~1");
  mkdirSync(temp);
  symlinkSync(temp, alias, "junction");
  const root = windowsCheckRoot(alias);
  expect(root).toBe(realpathSync.native(root));
  expect(root.startsWith(join(realpathSync.native(temp), "ws-package-"))).toBe(true);
});

test("Windows packaging inventories the final executable and resources", async ({
  onTestFinished,
}) => {
  for (const version of ["1.0.0", "1.0.0+abcd"]) {
    const project = folder(onTestFinished);
    const { afterSign } = windowsOptions(version, project);
    const appOutDir = join(project, "win-unpacked");
    const resources = join(appOutDir, "resources");
    mkdirSync(resources, { recursive: true });
    const executable = join(appOutDir, "Whaleshark.exe");
    writeFileSync(executable, "with icon");
    writeFileSync(join(resources, "app.asar"), "app");
    writeFileSync(join(resources, helperName), "helper");
    await afterSign({ appOutDir });
    await verifyInventory(appOutDir, version);
    writeFileSync(executable, "no icon  ");
    await expect(verifyInventory(appOutDir, version)).rejects.toThrow();
  }
});

function inOrder(source: string, ...steps: string[]) {
  let start = 0;
  for (const step of steps) {
    const index = source.indexOf(step, start);
    expect(index, step).toBeGreaterThanOrEqual(start);
    start = index + step.length;
  }
}

test("staging exits before the pinned installer's process, registration and shortcut changes", ({
  onTestFinished,
}) => {
  const { nsis } = windowsOptions("1.0.0", folder(onTestFinished));
  const hook = readFileSync(nsis.include, "utf8");
  const builder = createRequire(fromDesktop.resolve("electron-builder"));
  const template = (name: string) =>
    readFileSync(builder.resolve("app-builder-lib/templates/nsis/" + name), "utf8");
  inOrder(
    template("installer.nsi"),
    "Function .onInit",
    "!insertmacro preInit",
    "!insertmacro ALLOW_ONLY_ONE_INSTALLER_INSTANCE",
    "!insertmacro initMultiUser",
    "FunctionEnd",
    '!include "installSection.nsh"',
  );
  inOrder(
    template("installSection.nsh"),
    "!insertmacro CHECK_APP_RUNNING",
    "!insertmacro uninstallOldVersion",
    "!insertmacro installApplicationFiles",
    "!insertmacro registryAddInstallInfo",
    "!insertmacro addStartMenuLink",
    "!insertmacro StartApp",
  );
  inOrder(
    hook,
    "!ifndef BUILD_UNINSTALLER",
    "SetDatablockOptimize on",
    "!macro preInit",
    'StrCmp $EXEFILE "stage.exe" stage',
    'StrCmp $1 ".stage-" stage',
    '${GetOptions} $0 "/WHALESHARK"',
    "IfErrors manual",
    "stage:",
    "SetErrorLevel 1",
    "IfSilent 0 invalid",
    'StrCmpS $0 "/S /WHALESHARK-STAGE" 0 invalid',
    'StrCmpS $EXEFILE "stage.exe" 0 invalid',
    'StrCmp $EXEDIR "$LOCALAPPDATA\\Programs\\Whaleshark\\.stage-$1" 0 invalid',
    "UuidFromStringW",
    "GetDriveTypeW",
    "GetFileAttributesW",
    "IntOp $3 $3 & 0x400",
    '${GetParent} "$2" $2',
    'StrCpy $2 "$EXEDIR\\${VERSION}"',
    "StrLen $3 $2",
    "IntOp $4 ${NSIS_MAX_STRLEN} - 64",
    "IntCmp $3 $4 invalid 0 invalid",
    "CreateDirectoryW",
    "StrCmp $3 1 0 invalid",
    'SetOutPath "$2"',
    "IfErrors invalid",
    "SetCompress off",
    'File /oname=$PLUGINSDIR\\stage.7z "${APP_64}"',
    'Nsis7z::Extract "$PLUGINSDIR\\stage.7z"',
    "IfErrors invalid",
    'IfFileExists "$OUTDIR\\whaleshark-inventory.json" 0 invalid',
    "SetErrorLevel 0",
    "invalid:",
    "Quit",
    "manual:",
    "!macroend",
  );
  expect(hook.slice(hook.indexOf("stage:"), hook.indexOf("manual:"))).not.toMatch(
    /manual|!insertmacro|^\s*(?:Exec|Return|WriteReg|Delete|RMDir|CreateShortcut)/im,
  );
});

test("the installer repairs the menu entry, waits for the app's window, and deletes its copy of itself", ({
  onTestFinished,
}) => {
  const { nsis } = windowsOptions("1.0.0", folder(onTestFinished));
  const builder = createRequire(fromDesktop.resolve("electron-builder"));
  const template = (name: string) =>
    readFileSync(builder.resolve("app-builder-lib/templates/nsis/" + name), "utf8");
  inOrder(
    template("installSection.nsh"),
    "!insertmacro installApplicationFiles",
    'StrCpy $launchLink "$newStartMenuLink"',
    "!insertmacro customInstall",
    "!ifdef RUN_AFTER_FINISH",
  );
  expect(template("include/installer.nsh")).toContain(
    '!insertmacro copyFile "$EXEPATH" "$LOCALAPPDATA\\${APP_INSTALLER_STORE_FILE}"',
  );
  expect(nsis.runAfterFinish).toBe(false);
  inOrder(
    readFileSync(nsis.include, "utf8"),
    "!macro deleteKeptInstaller",
    'Delete "$LOCALAPPDATA\\${APP_INSTALLER_STORE_FILE}"',
    "!macro customInstall",
    "!insertmacro deleteKeptInstaller",
    'CreateShortCut "$newStartMenuLink" "$appExe"',
    "${ifNot} ${Silent}",
    "Opening Whaleshark...",
    "${StdUtils.ExecShellAsUser}",
    "IsWindowVisible",
    "HideWindow",
    "SetForegroundWindow",
    "${endIf}",
    "!macro customUnInstall",
    "!insertmacro deleteKeptInstaller",
  );
});

test("uninstalling ends the start at sign-in, and an update keeps it", ({ onTestFinished }) => {
  const { nsis } = windowsOptions("1.0.0", folder(onTestFinished));
  const builder = createRequire(fromDesktop.resolve("electron-builder"));
  const uninstaller = readFileSync(
    builder.resolve("app-builder-lib/templates/nsis/uninstaller.nsh"),
    "utf8",
  );
  expect(uninstaller).toContain("!insertmacro customUnInstall");
  inOrder(
    readFileSync(nsis.include, "utf8"),
    "!else",
    "!macro customUnInstall",
    "${ifNot} ${isUpdated}",
    'DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "Whaleshark"',
    "${endIf}",
    "!macroend",
  );
});

function windowsServer(root: string, version: string) {
  const files: Record<string, string | Buffer> = {
    ...Object.fromEntries(windowsRequiredFiles.map((path) => [path, peFile()])),
    ...Object.fromEntries(Object.keys(programFiles).map((name) => [`guest/${name}`, "guest"])),
    "whaleshark-server.cmd": windowsLauncherText,
    "NODE-LICENSE": "licence",
    "NOTICES.txt": "notices",
    "scrcpy-server": "a program for Android",
    "package.json": "{}",
    "lib/main.js": "export {};",
    "node_modules/koffi/package.json": "{}",
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  writeManifest(root, {
    version,
    platform: "win32",
    arch: "x64",
    node: "26.15.1",
    protocol: 1,
    entry: "lib/main.js",
  });
  return root;
}

test("the Windows app carries the checked server of its own version, from its folder or its release file", ({
  onTestFinished,
}) => {
  const version = "1.2.3+abc";
  const root = folder(onTestFinished);
  const top = windowsReleaseFileName(version).slice(0, -".tar.gz".length);
  const bundle = windowsServer(join(root, "built", top), version);
  expect(carriedWindowsServer(bundle, version, join(root, "unused"))).toBe(bundle);
  expect(() => carriedWindowsServer(bundle, "1.2.4", join(root, "unused"))).toThrow(
    "The server is version 1.2.3+abc, and the app is 1.2.4",
  );
  const packed = join(root, "packed");
  mkdirSync(packed);
  execFileSync("tar", [
    "-czf",
    join(packed, windowsReleaseFileName(version)),
    "-C",
    join(root, "built"),
    top,
  ]);
  const into = join(root, "into");
  mkdirSync(into);
  expect(carriedWindowsServer(packed, version, into)).toBe(join(into, top));
  for (const empty of [join(root, "nothing"), folder(onTestFinished)])
    expect(() => carriedWindowsServer(empty, version, into)).toThrow(
      'Build it on Linux x64 with "pnpm bundle:server --platform win32-x64"',
    );
  writeFileSync(join(bundle, "lib", "main.js"), "changed!!!");
  expect(() => carriedWindowsServer(bundle, version, into)).toThrow(
    "The server for Windows is not whole",
  );
});

test("the package check refuses a Windows app without its whole server", ({ onTestFinished }) => {
  const version = "1.2.3";
  const resources = folder(onTestFinished);
  expect(() => checkWindowsServer(resources, version)).toThrow();
  windowsServer(join(resources, "server"), version);
  checkWindowsServer(resources, version);
  expect(() => checkWindowsServer(resources, "1.2.4")).toThrow(
    "The packaged server is version 1.2.3, and the app is 1.2.4",
  );
  rmSync(join(resources, "server", "node.exe"));
  expect(() => checkWindowsServer(resources, version)).toThrow("The packaged server is not whole");
});

test("a Windows archive is unpacked by Windows' own tar, which reads a drive letter as a drive", () => {
  expect(tarProgram("linux")).toBe("tar");
  expect(tarProgram("win32", "C:\\Windows")).toContain("System32");
  expect(() => tarProgram("win32", "")).toThrow("SystemRoot");
});
