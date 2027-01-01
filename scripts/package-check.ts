import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  createReadStream,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { verifyPackage } from "../apps/desktop/src/update/inventory.ts";
import { checkDisplay, onDisplay } from "./electron-process.ts";
import { bundleDir, bundlePlatforms } from "./server-bundle.ts";
import { bundleProblem } from "./bundle-problems.ts";
import { describeFile } from "./server-release.ts";
import { parseServerRelease, releaseListFileName } from "../apps/server/src/bundle/release.ts";
import { desktopTimeoutMs, smokeResult } from "../apps/desktop/src/smoke-timing.ts";
import { desktopSmoke } from "../apps/desktop/src/desktop-smoke.ts";
import { sandboxMessage } from "../apps/desktop/src/instance.ts";
import { readManifest, verifyBundle } from "../apps/server/src/bundle/manifest.ts";
import {
  builtHelper,
  helperName,
  installerName,
  checkInstaller,
  windowsPath,
  desktopRelease,
  checkSize,
  fromDesktop,
  packageDir,
} from "./desktop-package.ts";
import { buildKey, keyNames, otherKind, trustedKey } from "./release-key.ts";
import { releaseKind } from "./release-manifest.ts";
import { bundleEnvironment } from "./server-bundle-check.ts";

export function newestImage(folder: string) {
  const images = readdirSync(folder, { withFileTypes: true })
    .filter((file) => file.isFile() && file.name.endsWith(".AppImage"))
    .map((file) => join(folder, file.name));
  const newest = images.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  if (!newest) throw new Error("No AppImage found");
  return newest;
}

export function checkArchive(files: string[], windows = false) {
  const expected = new Set([
    "/package.json",
    "/dist",
    "/dist/main.cjs",
    "/dist/preload.cjs",
    ...(windows ? ["/assets", "/assets/icon.png"] : ["/dist/askpass.cjs"]),
    "/web",
    "/web/index.html",
    "/web/mcp-app.html",
    "/web/assets",
  ]);
  for (const entry of files) {
    const file = windows ? entry.replaceAll("\\", "/") : entry;
    if (
      !expected.delete(file) &&
      !/^\/web\/(?:media-worker-[^/]+\.js|assets\/(?:[^/]+\.(?:css|js|svg|woff2)|(?:favicon|icon)-[^/]+\.png))$/.test(
        file,
      )
    )
      throw new Error(`Unexpected asar entry ${file}`);
  }
  if (expected.size) throw new Error(`Missing asar entries: ${[...expected].join(", ")}`);
}

export function checkEntry(text: string) {
  const exec = text.split("\n").find((line) => line.startsWith("Exec="));
  if (!exec?.split(/\s+/).includes("--class=whaleshark") || exec.includes("--no-sandbox"))
    throw new Error("Invalid AppImage desktop command");
}

function archiveReader() {
  const builder = createRequire(fromDesktop.resolve("electron-builder"));
  const lib = createRequire(builder.resolve("app-builder-lib"));
  return lib("@electron/asar") as {
    listPackage(path: string): string[];
    statFile(path: string, name: string, follow: boolean): { size?: number; unpacked?: boolean };
    extractFile(path: string, name: string): Buffer;
  };
}

function checkElectronLicences(app: string) {
  for (const name of ["LICENSE.electron.txt", "LICENSES.chromium.html"])
    if (!statSync(join(app, name), { throwIfNoEntry: false })?.size)
      throw new Error(`The package holds no ${name}`);
}

function checkLayout(app: string, windows = false) {
  const resources = join(app, "resources");
  const archive = join(resources, "app.asar");
  const asar = archiveReader();
  checkArchive(asar.listPackage(archive), windows);
  if (readdirSync(join(app, "locales")).join() !== "en-US.pak")
    throw new Error("Expected only en-US");
  checkElectronLicences(app);
  return { resources, archive, asar };
}

function linuxLayout(app: string) {
  const { resources } = checkLayout(app);
  checkEntry(readFileSync(join(app, "whaleshark.desktop"), "utf8"));
  const server = checkExtractedServer(join(resources, "server"));
  checkRelease(
    resources,
    server.version,
    dirname(bundleDir("linux-x64")),
    process.env.WHALESHARK_RELEASE_LIST,
  );
  return server;
}

export function checkKey(resources: string, version: string, release: boolean, source?: string) {
  const kind = releaseKind(version);
  const expected = release ? buildKey(source, kind) : undefined;
  const actual = trustedKey(resources, kind);
  if (existsSync(join(resources, keyNames[otherKind(kind)])))
    throw Error("Unexpected packaged release key");
  if (expected ? !actual?.equals(expected) : actual !== undefined)
    throw Error("Unexpected packaged release key");
  return !!expected;
}

export function checkRelease(
  resources: string,
  version: string,
  folder: string,
  list?: string,
  source?: string,
) {
  checkKey(resources, version, list !== undefined, source);
  const path = join(resources, releaseListFileName);
  if (list === undefined) {
    if (readdirSync(resources).includes(releaseListFileName))
      throw Error("Unexpected packaged release list");
    return;
  }
  const bytes = desktopRelease(path, version);
  if (!bytes.equals(desktopRelease(list, version)))
    throw Error("The packaged release list changed");
  const release = parseServerRelease(bytes.toString());
  const file = release.files["linux-x64"];
  const actual = describeFile({ folder, version, name: file.name });
  if (file.size !== actual.size || file.sha256 !== actual.sha256)
    throw new Error("The x64 release differs from the bundled tarball");
}

export function checkExtractedServer(folder: string) {
  const manifest = readManifest(folder);
  const problem = verifyBundle(folder, manifest);
  if (problem) throw new Error(problem);
  return {
    executable: join(folder, "node"),
    args: ["--disable-sigusr1", join(folder, manifest.entry)],
    version: manifest.version,
  };
}

export function packageEnv(root: string, source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = bundleEnvironment(root, "/usr/bin:/bin");
  env.TMPDIR = root;
  env.WHALESHARK_TERMINAL_HOST = "detached";
  if (source.DISPLAY) env.DISPLAY = source.DISPLAY;
  if (source.XAUTHORITY) env.XAUTHORITY = source.XAUTHORITY;
  if (source.WAYLAND_DISPLAY) {
    if (isAbsolute(source.WAYLAND_DISPLAY)) env.WAYLAND_DISPLAY = source.WAYLAND_DISPLAY;
    else if (source.XDG_RUNTIME_DIR)
      env.WAYLAND_DISPLAY = join(source.XDG_RUNTIME_DIR, source.WAYLAND_DISPLAY);
  }
  return env;
}

/** Some versions of `xvfb-run` send the error output of what they start to the normal output. */
export function refusedSandbox({
  status,
  stdout,
  stderr,
}: {
  status: number | null;
  stdout: string | null;
  stderr: string | null;
}) {
  return status === 1 && [stdout, stderr].some((output) => output?.includes(sandboxMessage));
}

function checkSandbox(executable: string, root: string, env: NodeJS.ProcessEnv) {
  const headless = !env.DISPLAY && !env.WAYLAND_DISPLAY;
  const args = ["--no-sandbox", `--data-dir=${join(root, "refusal")}`];
  const result = spawnSync(
    headless ? "xvfb-run" : executable,
    headless ? ["-a", executable, "--ozone-platform=x11", ...args] : args,
    { cwd: root, env, encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" },
  );
  if (!refusedSandbox(result)) throw new Error("Expected a sandbox refusal with exit code 1");
}

function checkRestartOnDisplay(image: string, root: string) {
  const env = packageEnv(root, process.env);
  const [command, args] = onDisplay(
    process.execPath,
    [join(import.meta.dirname, "check-package-restart.ts"), image, root],
    checkDisplay(env),
  );
  execFileSync(command, args, { cwd: root, env, stdio: "inherit" });
}

export async function checkPackage(file?: string) {
  if (process.platform === "win32") return checkWindowsPackage(file);
  const image = file ? resolve(file) : newestImage(packageDir);
  checkSize(statSync(image).size);
  const fixed = process.env.WHALESHARK_PACKAGE_CHECK_DIR;
  const root = fixed || mkdtempSync(join(tmpdir(), "ws-package-"));
  if (fixed) mkdirSync(root, { mode: 0o700 });
  try {
    checkRestartOnDisplay(image, root);
    const env = packageEnv(root, process.env);
    execFileSync(image, ["--appimage-extract"], {
      cwd: root,
      env,
      stdio: ["ignore", "ignore", "inherit"],
    });
    const app = join(root, "squashfs-root");
    const server = linuxLayout(app);
    const executable = join(app, "AppRun");
    const bin = join(root, "bin");
    mkdirSync(bin);
    env.PATH = bin + ":" + env.PATH;
    for (const blocked of [false, true]) {
      writeFileSync(
        join(bin, "unshare"),
        `#!/bin/sh
[ "$*" = "--user --map-root-user --net true" ] || exit 2
exit ${blocked ? 1 : 0}
`,
        { mode: 0o755 },
      );
      env.WHALESHARK_SMOKE_SANDBOX = blocked ? "off" : "on";
      if ((await desktopSmoke({ server, env, root }, executable)) !== 0)
        throw new Error(
          "Packaged desktop smoke check failed with sandbox " + env.WHALESHARK_SMOKE_SANDBOX,
        );
      checkSandbox(executable, root, env);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function windowsVersion(archive: string, asar: ReturnType<typeof archiveReader>) {
  const { size, unpacked } = asar.statFile(archive, "package.json", false);
  if (unpacked || size === undefined || !Number.isSafeInteger(size) || size < 1 || size > 64 * 1024)
    throw Error("Invalid packaged manifest size");
  const manifest = JSON.parse(asar.extractFile(archive, "package.json").toString("utf8")) as Record<
    string,
    unknown
  >;
  if (
    manifest.name !== "Whaleshark" ||
    manifest.productName !== "Whaleshark" ||
    manifest.main !== "dist/main.cjs" ||
    typeof manifest.version !== "string"
  )
    throw Error("Invalid Windows app manifest");
  return manifest.version;
}

async function helperDigest(path: string, limit: number) {
  const file = lstatSync(path);
  if (!file.isFile() || !file.size || file.size > limit)
    throw Error("Invalid askpass helper size or type");
  const hash = createHash("sha256");
  const streamBytes: AsyncIterable<Buffer> = createReadStream(path, { end: limit - 1 });
  for await (const chunk of streamBytes) hash.update(chunk);
  return hash.digest("hex");
}

const windowsServerFolder = "server";

/** Throws unless the app carries the whole server for Windows x64 of its own version. */
export function checkWindowsServer(resources: string, version: string) {
  const server = join(resources, windowsServerFolder);
  const manifest = readManifest(server, "win32");
  if (manifest.version !== version)
    throw Error(`The packaged server is version ${manifest.version}, and the app is ${version}`);
  const problem =
    verifyBundle(server, manifest) ?? bundleProblem(server, bundlePlatforms["win32-x64"]);
  if (problem !== undefined) throw Error(`The packaged server is not whole: ${problem}`);
}

export async function checkWindowsResources(
  resources: string,
  helper: string,
  version: string,
  list?: string,
  limit = 256 * 1024 * 1024,
  source?: string,
) {
  const expected = ["app.asar", helperName];
  if (list !== undefined) {
    if (checkKey(resources, version, true, source)) expected.push(keyNames[releaseKind(version)]);
    expected.push(releaseListFileName);
    const actual = desktopRelease(join(resources, releaseListFileName), version);
    if (!actual.equals(desktopRelease(list, version)))
      throw Error("The packaged release list changed");
  }
  const files = readdirSync(resources).filter((name) => name !== windowsServerFolder);
  if (files.length !== expected.length || expected.some((name) => !files.includes(name)))
    throw Error("Unexpected Windows resources");
  if (
    (await helperDigest(helper, limit)) !== (await helperDigest(join(resources, helperName), limit))
  )
    throw Error("The packaged askpass helper changed");
}

export function windowsSmoke(
  root: string,
  systemRoot: string,
  run: (
    command: string,
    args: string[],
    options: import("node:child_process").SpawnSyncOptionsWithBufferEncoding,
  ) => {
    status: number | null;
    signal?: NodeJS.Signals | null;
    error?: Error;
    stderr?: Buffer;
  } = spawnSync,
) {
  const profile = join(root, "profile");
  mkdirSync(profile);
  const executable = windowsPath(join(root, "app", "Whaleshark.exe"));
  const started = Date.now();
  const result = run(
    executable,
    [
      "--smoke",
      `--smoke-user-data=${profile}`,
      `--user-data-dir=${profile}`,
      `--data-dir=${join(root, "instance")}`,
    ],
    {
      cwd: root,
      env: {
        SystemRoot: windowsPath(systemRoot),
        WINDIR: systemRoot,
        TEMP: root,
        TMP: root,
        HOME: root,
        USERPROFILE: root,
        APPDATA: root,
        LOCALAPPDATA: root,
      },
      stdio: ["ignore", "ignore", "pipe"],
      maxBuffer: 65536,
      timeout: desktopTimeoutMs,
      killSignal: "SIGKILL",
      windowsHide: true,
    },
  );
  const { passed, report } = smokeResult(profile, started, {
    code: result.status,
    signal: result.signal,
    stopped: result.error?.message,
  });
  process.stderr.write(report);
  if (result.error || !passed)
    throw Error(
      `Windows desktop smoke check failed (${result.error?.message ?? result.status}) ${result.stderr?.subarray(0, 64000).toString() ?? ""}`,
    );
}

export function windowsInstaller(folder: string, version: string, file?: string) {
  const name = installerName(version);
  const path = file === undefined ? join(folder, name) : resolve(windowsPath(file));
  if (basename(path) !== name || !readdirSync(dirname(path)).includes(name))
    throw Error("Expected " + name);
  const size = checkInstaller(path);
  return { path, size };
}

export function windowsCheckRoot(temp = tmpdir()) {
  return mkdtempSync(windowsPath(join(realpathSync.native(temp), "ws-package-")));
}

async function checkWindowsPackage(file?: string) {
  const folder = file === undefined ? packageDir : dirname(resolve(windowsPath(file)));
  const root = windowsCheckRoot();
  try {
    const app = join(root, "app");
    cpSync(join(folder, "win-unpacked"), app, { recursive: true });
    const { resources, archive, asar } = checkLayout(app, true);
    const version = windowsVersion(archive, asar);
    const installer = windowsInstaller(folder, version, file);
    if (
      readdirSync(app)
        .filter((name) => /\.exe$/i.test(name))
        .join() !== "Whaleshark.exe" ||
      existsSync(join(app, "server"))
    )
      throw Error("Expected only Whaleshark.exe");
    await checkWindowsResources(
      resources,
      builtHelper,
      version,
      process.env.WHALESHARK_RELEASE_LIST,
    );
    checkWindowsServer(resources, version);
    await verifyPackage(app, version);
    windowsSmoke(root, process.env.SystemRoot ?? "");
    console.log(`${installer.path} (${installer.size} bytes)`);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
