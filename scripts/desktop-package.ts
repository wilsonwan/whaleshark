import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, lstatSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { writeInventory } from "../apps/desktop/src/update/inventory.ts";
import { stageInclude } from "./windows-package-stage.ts";
import { buildKey, keyNames } from "./release-key.ts";
import { releaseKind } from "./release-manifest.ts";
import { nightlyVariable } from "./release-version.ts";
import { readBoundedBytes } from "../apps/desktop/src/bounded-file.ts";
import {
  checkBundleVersion,
  parseServerRelease,
  maxReleaseListBytes,
  releaseListFileName,
} from "../packages/server-release/src/release.ts";
import { bundleDir, bundleVersion, checkoutRoot } from "./server-bundle.ts";
import desktop from "../apps/desktop/package.json" with { type: "json" };

const appDir = join(checkoutRoot, "apps/desktop");
export const packageDir = join(appDir, "dist/package");
export const fromDesktop = createRequire(join(appDir, "package.json"));

export function checkSize(bytes: number) {
  if (bytes > 256 * 1024 * 1024) throw new Error("The AppImage exceeds 256 MiB");
}

export const helperName = "whaleshark-askpass.exe";
export const builtHelper = join(appDir, "dist", helperName);

export function windowsPath(value: string) {
  if (!value || value.length > 32767 || value.includes("\0")) throw Error("Invalid Windows path");
  return value;
}

export function installerName(version: string) {
  return `Whaleshark-Setup-${checkBundleVersion(version, "App version")}-x64.exe`;
}

export function checkInstaller(path: string, limit = 160 * 1024 * 1024) {
  const file = lstatSync(windowsPath(path));
  if (!file.isFile() || !file.size || file.size > limit)
    throw Error("Invalid Windows installer size or type");
  return file.size;
}

export function desktopRelease(path: string, version: string) {
  if (version.includes("+")) throw Error("A development package cannot carry a release list");
  const bytes = readBoundedBytes(
    process.platform === "win32" ? windowsPath(path) : path,
    maxReleaseListBytes,
  );
  const release = parseServerRelease(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (release.version !== version) throw Error("The release version differs from the desktop app");
  return bytes;
}

export function windowsBuild(
  build: string | undefined,
  list: string | undefined,
  arch: string,
  pnpm: string | undefined,
) {
  if (arch !== "x64") throw Error("The Windows desktop app requires x64");
  if (list !== undefined && build !== undefined)
    throw Error("A Windows release list cannot be used with --build");
  if (!pnpm) throw Error("Run the package script through pnpm");
  return {
    program: windowsPath(pnpm),
    args: ["--filter", "@whaleshark/web", "--filter", "@whaleshark/desktop", "build"],
  };
}

export function writeDesktopRelease(
  resources: string,
  version: string,
  release?: Buffer,
  source = appDir,
) {
  const kind = releaseKind(version);
  const key = release && buildKey(source, kind);
  for (const name of Object.values(keyNames)) rmSync(join(resources, name), { force: true });
  if (key) writeFileSync(join(resources, keyNames[kind]), key, { flag: "wx" });
  const target = join(resources, releaseListFileName);
  rmSync(target, { force: true });
  if (release) writeFileSync(target, release);
}

export function windowsOptions(version: string, projectDir: string) {
  return {
    extraMetadata: { description: desktop.productName, version },
    // electron-builder's 0.0.0 toolset invokes makensis.exe directly, preserving quoted arguments.
    toolsets: { nsis: "0.0.0", winCodeSign: "1.1.0" },
    win: {
      icon: join(appDir, "assets/icon.png"),
      signExecutable: false,
      requestedExecutionLevel: "asInvoker",
    },
    // The unsigned Windows exe still gets its icon and version between afterPack and afterSign.
    afterSign: ({ appOutDir }: { appOutDir: string }) => writeInventory(appOutDir, version),
    nsis: {
      include: stageInclude(projectDir),
      oneClick: true,
      perMachine: false,
      allowElevation: false,
      packElevateHelper: false,
      // The include opens the app, and keeps the installer's window until the app has its own.
      runAfterFinish: false,
      createDesktopShortcut: false,
      createStartMenuShortcut: true,
      shortcutName: desktop.productName,
      differentialPackage: false,
    },
  } as const;
}

/** The build id of a package made by hand: the commit, or `source` outside a Git checkout. */
export function ownBuild(list: string | undefined, env: NodeJS.ProcessEnv, cwd = checkoutRoot) {
  if (list !== undefined || env[nightlyVariable]) return;
  const commit = spawnSync("git", ["rev-parse", "--short=7", "HEAD"], { cwd, encoding: "utf8" });
  return commit.status === 0 ? commit.stdout.trim() : "source";
}

/** `way` is the folder with the packed programs that let guests in from outside. */
export function serverArgs(build: string | undefined, way: string | undefined): string[] {
  return ["bundle:server", ...(build ? ["--build", build] : []), ...(way ? ["--way", way] : [])];
}

export async function packageDesktop(args: string[], list = process.env.WHALESHARK_RELEASE_LIST) {
  const { values } = parseArgs({
    args,
    options: { build: { type: "string" }, way: { type: "string" } },
  });
  const build = values.build ?? ownBuild(list, process.env);
  if (build !== undefined && list !== undefined)
    throw Error("A release list cannot be used with --build");
  const version = bundleVersion(desktop.version, build, process.env);
  if (process.platform === "win32") {
    if (values.way !== undefined) throw Error("The Windows app holds no server for --way");
    const { program, args: argsForBuild } = windowsBuild(
      build,
      list,
      process.arch,
      process.env.npm_execpath,
    );
    execFileSync(program, argsForBuild, { stdio: "inherit", shell: false });
  } else {
    execFileSync("pnpm", ["build"], { stdio: "inherit" });
    execFileSync("pnpm", serverArgs(build, values.way), { stdio: "inherit" });
  }
  await buildImage(version, list);
}

export async function buildImage(version: string, list?: string) {
  const windows = process.platform === "win32";
  const release = list !== undefined ? desktopRelease(list, version) : undefined;
  if (windows) process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
  const builder = await import("../apps/desktop/src/packager.ts");
  const artifactName = windows ? installerName(version) : `Whaleshark-${version}-x86_64.AppImage`;
  const icon = join(appDir, "assets/icon.png");
  const projectDir = mkdtempSync(join(tmpdir(), "ws-desktop-"));
  try {
    const { name, productName, main } = desktop;
    writeFileSync(
      join(projectDir, "package.json"),
      JSON.stringify({
        productName,
        main,
        version,
        ...(windows ? { name: productName } : { name, desktopName: "whaleshark.desktop" }),
      }),
    );
    for (const file of [
      "dist/main.cjs",
      "dist/preload.cjs",
      ...(windows ? [] : ["dist/askpass.cjs"]),
    ])
      cpSync(join(appDir, file), join(projectDir, file));
    if (windows) cpSync(icon, join(projectDir, "assets/icon.png"));
    cpSync(join(checkoutRoot, "apps/web/dist"), join(projectDir, "web"), { recursive: true });
    await builder.build({
      projectDir,
      publish: "never",
      targets: windows
        ? builder.Platform.WINDOWS.createTarget("nsis", builder.Arch.x64)
        : builder.Platform.LINUX.createTarget("AppImage", builder.Arch.x64),
      config: {
        appId: "dev.whaleshark.app",
        productName,
        artifactName,
        directories: { output: packageDir },
        electronVersion: desktop.devDependencies.electron,
        electronDist: dirname(fromDesktop("electron") as string),
        npmRebuild: false,
        electronLanguages: ["en-US"],
        extraResources: windows
          ? [{ from: builtHelper, to: helperName }]
          : [{ from: icon, to: "icon.png" }],
        afterPack: ({ appOutDir }) => {
          const resources = join(appOutDir, "resources");
          rmSync(join(resources, "default_app.asar"), { force: true });
          writeDesktopRelease(resources, version, release);
          if (windows) return;
          cpSync(join(appDir, "AppRun"), join(appOutDir, "AppRun"));
          // The extraResources filter drops node_modules, including the server's native packages.
          cpSync(bundleDir("linux-x64"), join(appOutDir, "resources/server"), { recursive: true });
        },
        ...(windows
          ? windowsOptions(version, projectDir)
          : {
              toolsets: { appimage: "1.0.3" },
              linux: {
                icon,
                syncDesktopName: true,
                executableName: "whaleshark",
                category: "Development",
                desktop: { entry: { StartupWMClass: "whaleshark" } },
                executableArgs: ["--class=whaleshark"],
              },
              appImage: { compression: "zstd" },
            }),
      },
    });
    const path = join(packageDir, artifactName);
    const bytes = windows ? checkInstaller(path) : lstatSync(path).size;
    console.log(`${path} (${bytes} bytes)`);
    if (!windows) checkSize(bytes);
  } finally {
    rmSync(projectDir, { recursive: true, force: true });
  }
}

export function windowsArtifact(sha: string | undefined) {
  if (!sha || !/^[0-9a-f]{40}$/.test(sha)) throw Error("Expected a commit SHA");
  const build = sha.slice(0, 12);
  return { build, name: installerName(bundleVersion(desktop.version, build)) };
}
