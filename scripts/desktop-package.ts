import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { bundleDir, bundleVersion, checkoutRoot } from "./server-bundle.ts";
import desktop from "../apps/desktop/package.json" with { type: "json" };

const appDir = join(checkoutRoot, "apps/desktop");
export const packageDir = join(appDir, "dist/package");
export const fromDesktop = createRequire(join(appDir, "package.json"));

export function checkSize(bytes: number) {
  if (bytes > 256 * 1024 * 1024) throw new Error("The AppImage exceeds 256 MiB");
}

export async function packageDesktop(args: string[], list = process.env.WHALESHARK_RELEASE_LIST) {
  const {
    values: { build },
  } = parseArgs({ args, options: { build: { type: "string" } } });
  const version = bundleVersion(desktop.version, build);
  execFileSync("pnpm", ["build"], { stdio: "inherit" });
  execFileSync("pnpm", ["bundle:server", ...args], { stdio: "inherit" });
  await buildImage(version, list);
}

export async function buildImage(version: string, list?: string) {
  const builder = await import("../apps/desktop/src/packager.ts");
  const artifactName = `Whaleshark-${version}-x86_64.AppImage`;
  const icon = join(appDir, "assets/icon.png");
  const projectDir = mkdtempSync(join(tmpdir(), "ws-desktop-"));
  try {
    const { name, productName, main } = desktop;
    writeFileSync(
      join(projectDir, "package.json"),
      JSON.stringify({ name, productName, main, version, desktopName: "whaleshark.desktop" }),
    );
    for (const file of ["dist/main.cjs", "dist/preload.cjs", "dist/askpass.cjs"])
      cpSync(join(appDir, file), join(projectDir, file));
    cpSync(join(checkoutRoot, "apps/web/dist"), join(projectDir, "web"), { recursive: true });
    await builder.build({
      projectDir,
      publish: "never",
      targets: builder.Platform.LINUX.createTarget("AppImage", builder.Arch.x64),
      config: {
        appId: "dev.whaleshark.app",
        productName,
        artifactName,
        directories: { output: packageDir },
        electronVersion: desktop.devDependencies.electron,
        electronDist: dirname(fromDesktop("electron") as string),
        npmRebuild: false,
        electronLanguages: ["en-US"],
        extraResources: [{ from: icon, to: "icon.png" }],
        afterPack: ({ appOutDir }) => {
          // The extraResources filter drops node_modules, including the server's native packages.
          cpSync(bundleDir("linux-x64"), join(appOutDir, "resources/server"), { recursive: true });
          if (list) cpSync(list, join(appOutDir, "resources/server-release.json"));
          rmSync(join(appOutDir, "resources/default_app.asar"), { force: true });
        },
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
      },
    });
    const path = join(packageDir, artifactName);
    const bytes = statSync(path).size;
    console.log(`${path} (${bytes} bytes)`);
    checkSize(bytes);
  } finally {
    rmSync(projectDir, { recursive: true, force: true });
  }
}
