import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { goProcessors, wayFolder, type Go, type WayPlatform } from "./guest-way-toolchain.ts";
import { runIsolated } from "./guest-way-isolation.ts";

/** What the program needs of Tailscale. Every other part is left out, also one that is new. */
export const tailscaleParts = [
  "acme",
  "bakedroots",
  "dns",
  "gro",
  "health",
  "ipnbus",
  "nattraversal",
  "netstack",
  "peerapiserver",
  "serve",
  "udptransport",
];

/** The build tags that leave out all but `kept` of the parts that `files` name. */
export function omittedParts(
  files: readonly string[],
  kept: readonly string[] = tailscaleParts,
): string[] {
  const parts = files.flatMap((file) => /^feature_(\w+)_disabled\.go$/.exec(file)?.[1] ?? []);
  const missing = kept.filter((part) => !parts.includes(part));
  if (missing.length > 0) throw new Error(`Tailscale has no part named ${missing.join(", ")}`);
  if (!parts.includes("logtail")) throw new Error("Tailscale cannot be built without its logs");
  return parts.filter((part) => !kept.includes(part)).map((part) => `ts_omit_${part}`);
}

export const wayFileName = (version: string, platform: WayPlatform) =>
  `whaleshark-guest-way-${version}-${platform}.gz`;

/** Runs a tool of Go in the program's folder, and returns what it printed. */
export function runGo(go: Go, args: readonly string[], env: NodeJS.ProcessEnv = {}): string {
  return execFileSync(go.program, args, {
    cwd: wayFolder,
    env: { ...go.env, ...env },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });
}

export function buildTags(go: Go): string {
  runGo(go, ["mod", "download"]);
  const folder = runGo(go, ["list", "-m", "-f", "{{.Dir}}", "tailscale.com"]).trim();
  return omittedParts(readdirSync(join(folder, "feature/buildfeatures"))).join(",");
}

interface Build {
  tags: string;
  platform: WayPlatform;
  output: string;
  version: string;
}

export function buildWay(go: Go, { tags, platform, output, version }: Build): void {
  const committed = execFileSync("git", ["show", "-s", "--format=%ct", "HEAD"], {
    encoding: "utf8",
  }).trim();
  const values = `-s -w -X main.release=${version} -X main.built=${committed}`;
  const args = ["build", "-trimpath", "-buildvcs=false", "-tags", tags, "-ldflags", values];
  runGo(go, [...args, "-o", output, "."], { GOOS: "linux", GOARCH: goProcessors[platform] });
}

/** Builds the program for these platforms into its `dist`, packed as in a release. */
export function packWay(go: Go, version: string, platforms: readonly WayPlatform[]): string[] {
  const folder = join(wayFolder, "dist");
  mkdirSync(folder, { recursive: true });
  const tags = buildTags(go);
  return platforms.map((platform) => {
    const program = join(folder, `whaleshark-guest-way-${platform}`);
    buildWay(go, { tags, platform, output: program, version });
    const packed = join(folder, wayFileName(version, platform));
    writeFileSync(packed, gzipSync(readFileSync(program), { level: 9 }));
    return packed;
  });
}

function checkFormat(go: Go): void {
  const files = readdirSync(wayFolder).filter((name) => name.endsWith(".go"));
  const wrong = execFileSync(go.gofmt, ["-l", ...files], { cwd: wayFolder, encoding: "utf8" });
  if (wrong) throw new Error(`These files need pnpm way format:\n${wrong}`);
}

export function formatWay(go: Go): void {
  execFileSync(go.gofmt, ["-w", "."], { cwd: wayFolder, stdio: "inherit" });
}

/** Tests the program against Tailscale's test server, where the internet cannot be reached. */
export function testWay(go: Go, platform: WayPlatform, args: readonly string[]): void {
  const tags = buildTags(go);
  const folder = mkdtempSync(join(tmpdir(), "whaleshark-guest-way-"));
  try {
    const [tested, released, tests] = ["tested", "released", "tests"].map((name) =>
      join(folder, name),
    ) as [string, string, string];
    buildWay(go, { tags: `${tags},waytest`, platform, output: tested, version: "0.0.0" });
    buildWay(go, { tags, platform, output: released, version: "0.0.0" });
    runGo(go, ["test", "-tags", "waytest", "-c", "-o", tests, "."]);
    runIsolated([tests, "-test.timeout=5m", ...args], {
      cwd: folder,
      env: {
        PATH: process.env.PATH,
        TMPDIR: folder,
        GUEST_WAY_PROGRAM: tested,
        GUEST_WAY_RELEASE: released,
      },
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Checks the format, the modules and the code of every edition, then runs the tests. */
export function checkWay(go: Go, platform: WayPlatform): void {
  checkFormat(go);
  runGo(go, ["mod", "tidy", "-diff"]);
  runGo(go, ["mod", "verify"]);
  const tags = buildTags(go);
  for (const processor of Object.values(goProcessors))
    runGo(go, ["vet", "-tags", tags, "."], { GOARCH: processor });
  runGo(go, ["vet", "-tags", "waytest", "."]);
  testWay(go, platform, []);
}
