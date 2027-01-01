import { join } from "node:path";
import { acpRegistryEntry, type AcpEntry } from "@whaleshark/protocol";
import { z } from "zod";
import { findProgram } from "./agent-program.ts";
import { TextCleaner } from "./clean-text.ts";
import { maxJsonFileBytes, readJsonFile, writeJsonFile } from "./dictation/json-file.ts";

const base = "https://cdn.agentclientprotocol.com/registry/v1/latest/";
const builtIn = new Set([
  "claude",
  "claudecode",
  "claude-code",
  "claude-acp",
  "codex",
  "codex-acp",
  "antigravity",
  "antigravity-acp",
  "pi",
  "pi-acp",
  "opencode",
  "opencode-v2",
  "github-copilot-cli",
  "copilot",
  "grok",
  "grok-build",
]);
const index = z.object({
  version: z.literal("1.0.0"),
  agents: z
    .array(
      z.object({
        id: z.string(),
        distribution: z.object({
          npx: z.unknown().optional(),
          uvx: z.unknown().optional(),
          binary: z.unknown().optional(),
        }),
        name: z.string(),
        description: z.string().optional(),
        website: z.unknown().optional(),
        documentation: z.unknown().optional(),
        docs: z.unknown().optional(),
        source: z.unknown().optional(),
        repository: z.unknown().optional(),
        version: z.string(),
      }),
    )
    .min(1)
    .max(512),
});
const runner = z.strictObject({
  package: z.string().max(256),
  args: z.array(z.string()).optional(),
  env: z
    .record(
      z.string().regex(/^(?:AUGMENT|DROID|FACTORY|FAST_AGENT|VT_ACP)_[A-Z0-9_]+$/),
      z.string().regex(/^[\w.-]{1,128}$/),
    )
    .optional(),
});
const clean = new TextCleaner();
function line(text: string, length: number) {
  return clean
    .line(text, length)
    .replace(/\p{Cf}/gu, "")
    .trim();
}
export function safeMember(name: string) {
  const member = name.replace(/^\.\//, "");
  return member
    .split("/")
    .every((part) => part && part !== "." && part !== ".." && !/[\\:\p{Cc}]/u.test(part))
    ? member
    : undefined;
}
export const maxAcpTransfer = 1024 ** 3;
export function bzip2Program() {
  return findProgram("bzip2", ["/usr/bin", "/bin"]);
}

export function distributionFormat(archive: string) {
  const name = new URL(archive).pathname.toLowerCase();
  if (name.endsWith(".zip")) return "zip";
  if (name.endsWith(".tar")) return "tar";
  if (/\.(tar\.gz|tgz)$/.test(name)) return "tgz";
  if (/\.(tar\.bz2|tbz2?)$/.test(name)) return bzip2Program() ? "tbz" : undefined;
  if (name.endsWith(".gz")) return "gz";
  if (/\.(?:tar\.[^/]+|bz2|xz|txz|zst|tzst|7z|rar)$/.test(name)) return;
  return "raw";
}
const build = z.object({
  archive: z.string().optional(),
  url: z.string().optional(),
  cmd: z.string().optional(),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  sha256: z.string().optional(),
  checksum: z.string().optional(),
  size: z.int().nonnegative().optional(),
  bytes: z.int().nonnegative().optional(),
});
function address(value: unknown) {
  if (typeof value !== "string" || !/^https:\/\/[^\s\\]+$/i.test(value) || !URL.canParse(value))
    return;
  const url = new URL(value);
  if (!url.username && !url.password && value.length <= 2048) return value;
}
export type Release = { entry: AcpEntry; archive?: string };
function resolve(value: unknown, platform: NodeJS.Platform, arch: string) {
  const { agents } = index.parse(value);
  const os = platform === "win32" ? "windows" : platform;
  const cpus =
    arch === "x64" ? ["x86_64", "x64", "amd64"] : arch === "arm64" ? ["aarch64", "arm64"] : [arch];
  const entries = new Map<string, Release>();
  for (const {
    id: key,
    name,
    description,
    version,
    distribution,
    docs,
    documentation,
    website,
    source,
    repository,
  } of agents) {
    if (
      builtIn.has(key) ||
      !/^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(version) ||
      (entries.has(key) && !entries.get(key)?.archive)
    )
      continue;
    const common = {
      key,
      name: line(name, 128),
      description: line(description ?? "", 512),
      version,
      missing: false,
      docs: address(docs) ?? address(documentation) ?? address(website),
      source: address(source) ?? address(repository),
    };
    for (const command of ["npx", "uvx"] as const) {
      const run = runner.safeParse(distribution[command]).data;
      if (!run) continue;
      const suffix = (command === "npx" ? "@" : "==") + version;
      const valid =
        command === "npx"
          ? /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
          : /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
      if (!run.package.endsWith(suffix) || !valid.test(run.package.slice(0, -suffix.length)))
        continue;
      const entry = acpRegistryEntry.safeParse({
        ...common,
        command,
        args: [...(command === "npx" ? ["-y"] : []), run.package, ...(run.args ?? [])],
        defaults: run.env,
      }).data;
      if (entry) {
        entries.set(key, { entry });
        break;
      }
    }
    if (entries.has(key)) continue;
    const binaries = z.record(z.string(), z.unknown()).safeParse(distribution.binary).data;
    if (!binaries) continue;
    for (const cpu of cpus) {
      const file = build.safeParse(binaries[os + "-" + cpu] ?? binaries[platform + "-" + cpu]).data;
      if (!file) continue;
      const archive = address(file.archive ?? file.url);
      const command = file.cmd ?? file.command;
      if (!archive || !command || !safeMember(command) || !distributionFormat(archive)) continue;
      const bytes = file.bytes ?? file.size;
      if (bytes !== undefined && bytes > maxAcpTransfer) continue;
      const checksum = file.checksum?.replace(/^sha256:/i, "").toLowerCase();
      if (
        checksum !== undefined &&
        file.sha256 !== undefined &&
        checksum !== file.sha256.toLowerCase()
      )
        continue;
      const entry = acpRegistryEntry.safeParse({
        ...common,
        command,
        args: file.args ?? [],
        defaults: file.env,
        download: {
          bytes,
          sha256: file.sha256?.toLowerCase() ?? checksum,
        },
      }).data;
      if (entry) {
        entries.set(key, { entry, archive });
        break;
      }
    }
  }
  if (!entries.size) throw new Error("No supported releases");
  return [...entries.values()];
}

export function releases(
  value: unknown,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
) {
  return resolve(value, platform, arch).map((item) => item.entry);
}
export function savedRegistry(dir: string) {
  return resolve(readJsonFile(join(dir, "acp-registry.json")), process.platform, process.arch);
}
async function download(request: typeof fetch, url: string, limit: number, signal: AbortSignal) {
  const response = await request(url, { signal, redirect: "error" });
  if (!response.ok || !response.body) throw new Error("Unavailable");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error("Too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export async function registry(
  dir: string,
  request: typeof fetch = fetch,
  reviewed?: (rows: Release[]) => void,
) {
  function list(rows: Release[], cached: boolean) {
    reviewed?.(rows);
    return { entries: rows.map((row) => row.entry), cached };
  }
  const signal = AbortSignal.timeout(8000);
  try {
    const bytes = await download(request, base + "registry.json", maxJsonFileBytes, signal);
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const entries = resolve(value, process.platform, process.arch);
    writeJsonFile(join(dir, "acp-registry.json"), value);
    return list(entries, false);
  } catch {
    try {
      return list(savedRegistry(dir), true);
    } catch {
      return list([], true);
    }
  }
}
