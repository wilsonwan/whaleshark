import { createReadStream } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createZstdDecompress } from "node:zlib";
import { piSessionFolder } from "../pi-program.ts";
import { isWithin, systemSessionClock } from "../timeline.ts";
import { readDatabase } from "./native-db.ts";
import { UsageLog, type NativeUsage } from "./native-log.ts";

interface Cached {
  stamp: string;
  log: UsageLog;
}
const markers: Record<string, RegExp> = {
  codex: /"(?:session_meta|turn_context|token_count)"/,
  claudecode: /"usage"/,
  pi: /"(?:session|usage)"/,
  copilot: /"session\.(?:start|shutdown)"/,
  grok: /"usage"/,
};
async function readLog(file: string, log: UsageLog) {
  const source = createReadStream(file, { highWaterMark: 256 * 1024 });
  const input = file.endsWith(".zst") ? source.pipe(createZstdDecompress()) : source;
  if (input !== source) source.on("error", (error) => input.destroy(error));
  const marker = markers[log.agent]!;
  let pending = "",
    skip = false;
  try {
    for await (const chunk of input.setEncoding("utf8")) {
      const data = pending + String(chunk);
      let start = 0,
        end;
      while ((end = data.indexOf("\n", start)) !== -1) {
        const line = data.slice(start, end);
        if (!skip && marker.test(line)) log.parse(line);
        skip = false;
        start = end + 1;
      }
      pending = data.slice(start);
      if (pending.length > 16 * 1024 * 1024) skip = true;
      if (skip) pending = "";
    }
    if (!skip && marker.test(pending)) log.parse(pending);
  } finally {
    source.destroy();
  }
}
async function* sources(agent: string, root: string) {
  if (agent === "opencode") {
    yield root;
    return;
  }
  yield* files(root, agent);
  if (agent === "codex") yield* files(join(dirname(root), "archived_sessions"), agent);
}

async function* files(root: string, agent: string, depth = 0): AsyncGenerator<string> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory() && depth < 6) yield* files(path, agent, depth + 1);
    if (!entry.isFile()) continue;
    if (
      agent === "antigravity"
        ? entry.name.endsWith(".db")
        : agent === "copilot"
          ? entry.name === "events.jsonl"
          : /\.jsonl(?:\.zst)?$/.test(entry.name)
    )
      yield path;
  }
}
export function conversationRoot(
  agent: string,
  env: NodeJS.ProcessEnv,
  home = env.HOME || homedir(),
) {
  switch (agent) {
    case "codex":
      return join(env.CODEX_HOME || join(home, ".codex"), "sessions");
    case "claudecode":
      return join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects");
    case "pi":
      return piSessionFolder({
        HOME: home,
        PI_CODING_AGENT_DIR: env.PI_CODING_AGENT_DIR ?? "",
        PI_CODING_AGENT_SESSION_DIR: env.PI_CODING_AGENT_SESSION_DIR ?? "",
      });
    case "copilot":
      return join(home, ".copilot/session-state");
    case "grok":
      return join(home, ".grok/sessions");
    case "antigravity":
      return join(home, ".gemini/antigravity-cli/conversations");
    case "opencode":
      return join(env.XDG_DATA_HOME || join(home, ".local/share"), "opencode/opencode.db");
    default:
      return home;
  }
}

export class NativeHistory {
  #cache = new Map<string, Cached>();
  #active?: Promise<void>;
  #updated = 0;
  #roots: [string, string][];
  #configured?: (agent: string) => Promise<Iterable<string>>;
  rows: NativeUsage[] = [];
  constructor(
    home = homedir(),
    env: NodeJS.ProcessEnv = process.env,
    configured?: (agent: string) => Promise<Iterable<string>>,
  ) {
    this.#configured = configured;
    this.#roots = [...Object.keys(markers), "antigravity", "opencode"].map((agent) => [
      agent,
      conversationRoot(agent, env, home),
    ]);
  }
  async refresh() {
    if (!this.#active)
      this.#active = this.#scan().finally(() => {
        this.#active = undefined;
        this.#updated = Date.now();
      });
    await this.#active;
  }
  async snapshot() {
    if (!isWithin(systemSessionClock, this.#updated, 3000))
      await Promise.race([this.refresh(), delay(750, undefined, { ref: false })]);
    return { rows: this.rows, scanning: !!this.#active };
  }
  async #scan() {
    const since = Date.now() - 91 * 86400000;
    const cache = new Map<string, Cached>();
    const records = new Map<string, NativeUsage>();
    for (const [agent, base] of this.#roots) {
      const extra = await this.#configured?.(agent).catch(() => []);
      for (const root of new Set([base, ...(extra ?? [])])) {
        const database = agent === "opencode" || agent === "antigravity";
        for await (const path of sources(agent, root)) {
          try {
            const stat = await lstat(path);
            if (!stat.isFile()) continue;
            const wal = database ? await lstat(path + "-wal").catch(() => undefined) : undefined;
            if (Math.max(stat.mtimeMs, wal?.mtimeMs ?? 0) < since) continue;
            const stamp = [stat.ino, stat.size, stat.mtimeMs, wal?.size, wal?.mtimeMs].join(":");
            let item = this.#cache.get(path);
            if (item?.stamp !== stamp) {
              const log = new UsageLog(
                agent,
                agent === "copilot"
                  ? basename(dirname(path))
                  : basename(path).replace(/\.(?:db|jsonl(?:\.zst)?)$/, ""),
              );
              if (database) readDatabase(path, log, since);
              else await readLog(path, log);
              item = { stamp, log };
            }
            cache.set(path, item);
            for (const [key, value] of item.log.rows)
              if (value.at >= since) records.set(key, value);
          } catch {
            continue;
          }
        }
      }
    }
    this.#cache = cache;
    this.rows = Array.from(records.values()).sort((a, b) => a.at - b.at);
  }
}
