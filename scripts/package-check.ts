import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { bundleDir } from "./server-bundle.ts";
import { describeFile } from "./server-release.ts";
import {
  parseServerRelease,
  releaseListFileName,
  maxReleaseListBytes,
} from "../apps/server/src/bundle/release.ts";
import { readBounded } from "../apps/desktop/src/bounded-file.ts";
import { desktopSmoke } from "../apps/desktop/src/desktop-smoke.ts";
import { sandboxMessage } from "../apps/desktop/src/instance.ts";
import { readManifest, verifyBundle } from "../apps/server/src/bundle/manifest.ts";
import { checkSize, fromDesktop, packageDir } from "./desktop-package.ts";
import { bundleEnvironment } from "./server-bundle-check.ts";

export function newestImage(folder: string) {
  const images = readdirSync(folder, { withFileTypes: true })
    .filter((file) => file.isFile() && file.name.endsWith(".AppImage"))
    .map((file) => join(folder, file.name));
  const newest = images.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  if (!newest) throw new Error("No AppImage found");
  return newest;
}

export function checkArchive(files: string[]) {
  const expected = new Set([
    "/package.json",
    "/dist",
    "/dist/main.cjs",
    "/dist/preload.cjs",
    "/dist/askpass.cjs",
    "/web",
    "/web/index.html",
    "/web/assets",
  ]);
  for (const file of files) {
    if (!expected.delete(file) && !/^\/web\/assets\/[^/]+\.(?:css|js|woff2)$/.test(file))
      throw new Error(`Unexpected asar entry ${file}`);
  }
  if (expected.size) throw new Error(`Missing asar entries: ${[...expected].join(", ")}`);
}

export function checkEntry(text: string) {
  const exec = text.split("\n").find((line) => line.startsWith("Exec="));
  if (!exec?.split(/\s+/).includes("--class=whaleshark") || exec.includes("--no-sandbox"))
    throw new Error("Invalid AppImage desktop command");
}

function checkLayout(app: string) {
  const resources = join(app, "resources");
  const builder = createRequire(fromDesktop.resolve("electron-builder"));
  const lib = createRequire(builder.resolve("app-builder-lib"));
  const asar = lib("@electron/asar") as { listPackage(path: string): string[] };
  checkArchive(asar.listPackage(join(resources, "app.asar")));
  if (readdirSync(join(app, "locales")).join() !== "en-US.pak")
    throw new Error("Expected only en-US");
  checkEntry(readFileSync(join(app, "whaleshark.desktop"), "utf8"));
  const server = checkExtractedServer(join(resources, "server"));
  checkRelease(
    resources,
    server.version,
    dirname(bundleDir("linux-x64")),
    !!process.env.WHALESHARK_RELEASE_LIST,
  );
  return server;
}

export function checkRelease(
  resources: string,
  version: string,
  folder: string,
  required: boolean,
) {
  const path = join(resources, releaseListFileName);
  if (!required && !existsSync(path)) return;
  const release = parseServerRelease(readBounded(path, maxReleaseListBytes));
  if (release.version !== version)
    throw new Error("The release version differs from the bundled server");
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

function checkSandbox(executable: string, root: string, env: NodeJS.ProcessEnv) {
  const headless = !env.DISPLAY && !env.WAYLAND_DISPLAY;
  const args = ["--no-sandbox", `--data-dir=${join(root, "refusal")}`];
  const result = spawnSync(
    headless ? "xvfb-run" : executable,
    headless ? ["-a", executable, "--ozone-platform=x11", ...args] : args,
    { cwd: root, env, encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" },
  );
  if (result.status !== 1 || !result.stderr?.includes(sandboxMessage))
    throw new Error("Expected a sandbox refusal with exit code 1");
}

export async function checkPackage(file?: string) {
  const image = file ? resolve(file) : newestImage(packageDir);
  checkSize(statSync(image).size);
  const fixed = process.env.WHALESHARK_PACKAGE_CHECK_DIR;
  const root = fixed || mkdtempSync(join(tmpdir(), "ws-package-"));
  if (fixed) mkdirSync(root, { mode: 0o700 });
  try {
    const env = packageEnv(root, process.env);
    execFileSync(image, ["--appimage-extract"], {
      cwd: root,
      env,
      stdio: ["ignore", "ignore", "inherit"],
    });
    const app = join(root, "squashfs-root");
    const server = checkLayout(app);
    const executable = join(app, "whaleshark");
    if ((await desktopSmoke({ server, env, root }, executable)) !== 0)
      throw new Error("Packaged desktop smoke check failed");
    checkSandbox(executable, root, env);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
