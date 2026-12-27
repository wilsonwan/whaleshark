import { join } from "node:path";
import { acpRegistryEntry } from "@whaleshark/protocol";
import { z } from "zod";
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
        distribution: z.object({ npx: z.unknown().optional(), uvx: z.unknown().optional() }),
        name: z.string(),
        description: z.string().optional(),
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
export function releases(value: unknown) {
  const { agents } = index.parse(value);
  const seen = new Set<string>();
  const entries = agents.flatMap(({ id: key, name, description, version, distribution }) => {
    if (seen.has(key)) throw new Error("Duplicate entry");
    seen.add(key);
    if (builtIn.has(key) || !/^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(version)) return [];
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
        key,
        name: line(name, 128),
        description: line(description ?? "", 512),
        version,
        command,
        args: [...(command === "npx" ? ["-y"] : []), run.package, ...(run.args ?? [])],

        defaults: run.env,
        missing: false,
      }).data;
      if (entry) return [entry];
    }
    return [];
  });
  if (!entries.length) throw new Error("No supported releases");
  return entries;
}
export function savedRegistry(dir: string) {
  return releases(readJsonFile(join(dir, "acp-registry.json")));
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
export async function registry(dir: string, request: typeof fetch = fetch) {
  const signal = AbortSignal.timeout(8000);
  try {
    const bytes = await download(request, base + "registry.json", maxJsonFileBytes, signal);
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const entries = releases(value);
    writeJsonFile(join(dir, "acp-registry.json"), value);
    return { entries, cached: false };
  } catch {
    try {
      return { entries: savedRegistry(dir), cached: true };
    } catch {
      return { entries: [], cached: true };
    }
  }
}
