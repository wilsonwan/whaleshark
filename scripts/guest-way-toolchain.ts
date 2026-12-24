import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureArchive, nodeCacheDir, type NodeDownload } from "./node-runtime.ts";

export const wayFolder = fileURLToPath(new URL("../apps/guest-way", import.meta.url));
export const wayPlatforms = ["linux-x64", "linux-arm64"] as const;
export type WayPlatform = (typeof wayPlatforms)[number];

/** What Go calls each processor. */
export const goProcessors: Readonly<Record<WayPlatform, string>> = {
  "linux-x64": "amd64",
  "linux-arm64": "arm64",
};

export interface GoToolchain {
  version: string;
  platforms: Record<WayPlatform, NodeDownload>;
}

export function parseGoToolchain(text: string): GoToolchain {
  const { version, platforms } = JSON.parse(text) as Partial<GoToolchain>;
  if (typeof version !== "string" || !/^1\.\d+\.\d+$/.test(version))
    throw new Error("go-toolchain.json has no version of Go");
  for (const platform of wayPlatforms) {
    const { url, sha256 } = platforms?.[platform] ?? {};
    if (url !== `https://go.dev/dl/go${version}.linux-${goProcessors[platform]}.tar.gz`)
      throw new Error(`go-toolchain.json has another address for ${platform}`);
    if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256))
      throw new Error(`go-toolchain.json has no SHA-256 for ${platform}`);
  }
  return { version, platforms: platforms as GoToolchain["platforms"] };
}

export function readGoToolchain(): GoToolchain {
  return parseGoToolchain(readFileSync(join(wayFolder, "go-toolchain.json"), "utf8"));
}

export function hostPlatform(
  system: string = process.platform,
  processor: string = process.arch,
): WayPlatform {
  const platform = wayPlatforms.find((each) => each === `${system}-${processor}`);
  if (!platform) throw new Error("The way for guests is built and tested on Linux only.");
  return platform;
}

export interface Go {
  program: string;
  gofmt: string;
  /** The folder of Go itself. */
  root: string;
  env: NodeJS.ProcessEnv;
}

/**
 * The pinned Go, downloaded by its SHA-256 when it is not in the cache. It takes nothing from a Go
 * that the computer has, and its modules only as `go.sum` names them.
 */
export async function ensureGo(): Promise<Go> {
  const { version, platforms } = readGoToolchain();
  const download = platforms[hostPlatform()];
  const cache = join(dirname(nodeCacheDir()), "go");
  const kept = join(cache, `go-${version}-${download.sha256.slice(0, 16)}`);
  if (!existsSync(kept)) {
    const archive = await ensureArchive({ ...download, cacheDir: cache });
    const fresh = mkdtempSync(join(cache, "extracting-"));
    try {
      execFileSync("tar", ["-xzf", archive, "-C", fresh], { stdio: "inherit" });
      renameSync(fresh, kept);
    } catch (error) {
      rmSync(fresh, { recursive: true, force: true });
      if (!existsSync(kept)) throw error;
    }
  }
  const root = join(kept, "go");
  const home = join(cache, "home");
  mkdirSync(home, { recursive: true });
  return {
    root,
    program: join(root, "bin/go"),
    gofmt: join(root, "bin/gofmt"),
    env: {
      PATH: process.env.PATH,
      HOME: home,
      GOROOT: root,
      GOPATH: join(cache, "path"),
      GOCACHE: join(cache, "build"),
      GOENV: "off",
      GOWORK: "off",
      GOTOOLCHAIN: "local",
      GOTELEMETRY: "off",
      GOFLAGS: "-mod=readonly",
      GOPROXY: "https://proxy.golang.org",
      CGO_ENABLED: "0",
    },
  };
}
