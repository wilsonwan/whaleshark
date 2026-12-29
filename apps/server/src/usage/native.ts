import { createReadStream } from "node:fs";
import { lstat, readdir, stat } from "node:fs/promises";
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
async function readLog(file: string, log: UsageLog, signal: AbortSignal) {
  const source = createReadStream(file, { highWaterMark: 256 * 1024, signal });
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
  for (const folder of foldersOf(agent, root)) yield* files(folder, agent);
}

const foldersOf = (agent: string, root: string) =>
  agent === "codex" ? [root, join(dirname(root), "archived_sessions")] : [root];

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

/** Whether a person allowed reading an agent. Undefined while nobody has answered. */
export type UsageAnswer = (agent: string) => boolean | undefined;

const mayRead = {
  usage: (answer: boolean | undefined) => answer === true,
  folders: (answer: boolean | undefined) => answer !== false,
};

class Reading {
  readonly agent: string;
  readonly root: string;
  readonly refused = new AbortController();
  cache = new Map<string, Cached>();
  rows: NativeUsage[] = [];
  updated = 0;
  active?: Promise<void>;

  constructor(agent: string, root: string) {
    this.agent = agent;
    this.root = root;
  }
}

export class NativeHistory {
  #readings: Map<string, Reading>;
  #configured?: (agent: string) => Promise<Iterable<string>>;
  #answer: UsageAnswer;

  constructor(
    home = homedir(),
    env: NodeJS.ProcessEnv = process.env,
    configured?: (agent: string) => Promise<Iterable<string>>,
    answer: UsageAnswer = () => undefined,
  ) {
    this.#configured = configured;
    this.#answer = answer;
    this.#readings = new Map(
      [...Object.keys(markers), "antigravity", "opencode"].map((agent) => [
        agent,
        new Reading(agent, conversationRoot(agent, env, home)),
      ]),
    );
  }

  /** What was read of the agents that may be counted, oldest first. */
  get rows() {
    return this.#rows("usage");
  }

  /** Drops what was read of the agent, and ends a reading on its way. */
  forget(agent: string) {
    const reading = this.#readings.get(agent);
    if (!reading) return;
    reading.refused.abort();
    this.#readings.set(agent, new Reading(agent, reading.root));
  }

  async refresh() {
    await Promise.all(this.#allowed("usage").map((reading) => this.#refresh(reading)));
  }

  /** `folders` also reads agents that were not answered, so it never goes into a usage report. */
  async snapshot(use: keyof typeof mayRead = "usage") {
    const old = this.#allowed(use).filter(
      ({ updated }) => !isWithin(systemSessionClock, updated, 3000),
    );
    if (old.length)
      await Promise.race([
        Promise.all(old.map((reading) => this.#refresh(reading))),
        delay(750, undefined, { ref: false }),
      ]);
    return {
      rows: this.#rows(use),
      scanning: this.#allowed(use).some(({ active }) => active !== undefined),
    };
  }

  /** Whether a place where the agent saves conversations exists. It opens none. */
  async exists(agent: string) {
    const reading = this.#readings.get(agent);
    if (!reading) return false;
    for (const root of await this.#roots(reading)) {
      const found = await Promise.all(
        agent === "opencode"
          ? [
              lstat(root).then(
                (file) => file.isFile(),
                () => false,
              ),
            ]
          : foldersOf(agent, root).map((folder) =>
              stat(folder).then(
                (place) => place.isDirectory(),
                () => false,
              ),
            ),
      );
      if (found.includes(true)) return true;
    }
    return false;
  }

  #allowed(use: keyof typeof mayRead) {
    return [...this.#readings.values()].filter(({ agent }) => mayRead[use](this.#answer(agent)));
  }

  #rows(use: keyof typeof mayRead) {
    return this.#allowed(use)
      .flatMap(({ rows }) => rows)
      .sort((a, b) => a.at - b.at);
  }

  async #roots({ agent, root }: Reading) {
    const extra = await this.#configured?.(agent).catch(() => []);
    return new Set([root, ...(extra ?? [])]);
  }

  #refresh(reading: Reading) {
    reading.active ??= this.#scan(reading).finally(() => {
      reading.active = undefined;
      reading.updated = Date.now();
    });
    return reading.active;
  }

  async #scan(reading: Reading) {
    const { agent } = reading;
    const { signal } = reading.refused;
    const since = Date.now() - 91 * 86400000;
    const cache = new Map<string, Cached>();
    const records = new Map<string, NativeUsage>();
    const database = agent === "opencode" || agent === "antigravity";
    for (const root of await this.#roots(reading)) {
      if (signal.aborted) return;
      for await (const path of sources(agent, root)) {
        if (signal.aborted) return;
        try {
          const info = await lstat(path);
          if (!info.isFile()) continue;
          const wal = database ? await lstat(path + "-wal").catch(() => undefined) : undefined;
          if (Math.max(info.mtimeMs, wal?.mtimeMs ?? 0) < since) continue;
          const stamp = [info.ino, info.size, info.mtimeMs, wal?.size, wal?.mtimeMs].join(":");
          let item = reading.cache.get(path);
          if (item?.stamp !== stamp) {
            const log = new UsageLog(
              agent,
              agent === "copilot"
                ? basename(dirname(path))
                : basename(path).replace(/\.(?:db|jsonl(?:\.zst)?)$/, ""),
            );
            if (signal.aborted) return;
            if (database) readDatabase(path, log, since);
            else await readLog(path, log, signal);
            item = { stamp, log };
          }
          cache.set(path, item);
          for (const [key, value] of item.log.rows) if (value.at >= since) records.set(key, value);
        } catch {
          continue;
        }
      }
    }
    if (signal.aborted) return;
    reading.cache = cache;
    reading.rows = Array.from(records.values()).sort((a, b) => a.at - b.at);
  }
}
