import type { DatabaseSync } from "node:sqlite";
import type { Agent } from "@whaleshark/protocol";
import { z } from "zod";
import type { AgentAdapter, AgentCheck } from "../adapter.ts";
import { compareVersions, formatVersion, parseVersion } from "../agent-versions.ts";
import { isWithin, type SessionClock } from "../timeline.ts";

export const day = 86_400_000;
const packages = new Map([
  ["claudecode", "@anthropic-ai/claude-code"],
  ["codex", "@openai/codex"],
  ["copilot", "@github/copilot"],
  ["opencode", "@opencode/cli"],
  ["pi", "@earendil-works/pi-coding-agent"],
]);

export type ReleaseSource = (url: string, signal: AbortSignal) => Promise<Response>;

const publisher: ReleaseSource = (url, signal) => fetch(url, { signal, redirect: "error" });

const saved = z.object({
  version: z.string().nullable(),
  firstSeen: z.int().nonnegative(),
  pending: z.object({ version: z.string(), firstSeen: z.int().nonnegative() }).optional(),
  checkedAt: z.int().nonnegative(),
  failed: z.boolean(),
});
type Saved = z.output<typeof saved>;

interface Options {
  db: DatabaseSync;
  clock: SessionClock;
  adapters: readonly AgentAdapter[];
  check: (adapter: AgentAdapter) => Promise<AgentCheck>;
  enabled: () => boolean;
  removed: (id: string) => boolean;
  source?: ReleaseSource;
}

function stable(text: string | null) {
  const parsed = text && parseVersion(text);
  return parsed && formatVersion(parsed) === text ? parsed : undefined;
}

export function newerVersion(latest: string | null, installed: string | null) {
  const next = stable(latest);
  const previous = stable(installed);
  return !!next && !!previous && compareVersions(next, previous) > 0;
}

function candidate(entry: Saved, installed: string | null, now?: number) {
  const { version, firstSeen, pending } = entry;
  if (!version || !newerVersion(version, installed)) return;
  if (
    now !== undefined &&
    firstSeen + day > now &&
    pending &&
    newerVersion(pending.version, installed)
  )
    return pending;
  return { version, firstSeen };
}

async function read(source: ReleaseSource, name: string, signal: AbortSignal) {
  const response = await source("https://registry.npmjs.org/" + name + "/latest", signal);
  if (!response.ok || !response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 256 * 1024) {
      void reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const { version } = z
    .object({ version: z.string() })
    .parse(JSON.parse(Buffer.concat(chunks).toString()));
  return stable(version) ? version : null;
}

export class AgentReleases {
  #options: Options;
  #results = new Map<string, Saved>();
  #running = new Map<string, Promise<void>>();
  #controller = new AbortController();
  #timer?: unknown;

  constructor(options: Options) {
    this.#options = options;
    for (const id of packages.keys()) {
      const row = options.db
        .prepare("SELECT value FROM settings WHERE name = ?")
        .get("agentRelease." + id);
      if (!row) continue;
      try {
        this.#results.set(id, saved.parse(JSON.parse(String(row.value))));
      } catch {
        continue;
      }
    }
    this.schedule();
  }

  supports(id: string) {
    return (
      packages.has(id) &&
      this.#options.adapters.some((a) => a.id === id && a.setup?.install?.command)
    );
  }

  #allowed(id: string) {
    return (
      !this.#controller.signal.aborted &&
      this.#options.enabled() &&
      !this.#options.removed(id) &&
      this.supports(id)
    );
  }

  result(id: string, local: Pick<Agent, "version" | "state">): Agent["release"] {
    const entry = this.#results.get(id);
    if (!entry || local.state === "missing" || !this.#allowed(id)) return;
    const latestVersion = entry.failed ? null : entry.version;
    return {
      latestVersion,
      checkedAt: entry.checkedAt,
      newer: newerVersion(latestVersion, local.version),
    };
  }

  hasResult(id: string) {
    return this.#results.has(id);
  }

  update(id: string, local: Pick<Agent, "version" | "state">, automatic: boolean) {
    const entry = this.#results.get(id);
    if (!entry || local.state === "missing" || !this.#allowed(id)) return;
    if (entry.failed && !(automatic && local.state === "outdated")) return;
    return candidate(entry, local.version, automatic ? this.#options.clock.now() : undefined);
  }

  schedule() {
    this.close();
    if (!this.#options.enabled()) return;
    this.#controller = new AbortController();
    this.#schedule(this.#controller.signal, 60_000);
  }

  #schedule(signal: AbortSignal, delay: number) {
    if (signal.aborted) return;
    const { clock } = this.#options;
    this.#timer = clock.setTimeout(() => {
      void this.refresh(false).then(() => {
        const due = [...this.#results.values()]
          .map((r) => r.checkedAt + day - clock.now())
          .filter((ms) => ms > 0);
        this.#schedule(signal, Math.max(60_000, Math.min(day, ...due)));
      });
    }, delay);
  }

  close() {
    this.#options.clock.clearTimeout(this.#timer);
    this.#controller.abort();
    this.#running.clear();
  }

  async refresh(force: boolean) {
    await Promise.all(this.#options.adapters.map((adapter) => this.lookup(adapter, force)));
  }

  async lookup(adapter: AgentAdapter, force: boolean) {
    const { id } = adapter;
    if (!this.#allowed(id)) return;
    const running = this.#running.get(id);
    if (running) return running;
    const previous = this.#results.get(id);
    if (!force && previous && isWithin(this.#options.clock, previous.checkedAt, day)) return;
    const signal = this.#controller.signal;
    const lookup = this.#lookup(adapter, signal).finally(() => {
      if (!signal.aborted) this.#running.delete(id);
    });
    this.#running.set(id, lookup);
    return lookup;
  }

  async #lookup(adapter: AgentAdapter, signal: AbortSignal) {
    const { id } = adapter;
    const { clock, db, source = publisher } = this.#options;
    const local = await this.#options.check(adapter);
    if (local.state === "missing" || signal.aborted || !this.#allowed(id)) return;
    const controller = new AbortController();
    const stop = AbortSignal.any([signal, controller.signal]);
    const timer = clock.setTimeout(() => controller.abort(), 5_000);
    const aborted = new Promise<null>((resolve) =>
      stop.addEventListener("abort", () => resolve(null), { once: true }),
    );
    const latest = await Promise.race([
      read(source, packages.get(id)!, stop).catch(() => null),
      aborted,
    ]);
    clock.clearTimeout(timer);
    controller.abort();
    if (signal.aborted || !this.#allowed(id)) return;
    const previous = this.#results.get(id);
    const checkedAt = clock.now();
    const version = latest ?? previous?.version ?? null;
    const prior = previous && candidate(previous, local.version, checkedAt);
    const result = {
      version,
      firstSeen: previous?.version === version ? previous.firstSeen : checkedAt,
      pending: prior && newerVersion(version, prior.version) ? prior : undefined,
      checkedAt,
      failed: latest === null,
    };
    this.#results.set(id, result);
    try {
      db.prepare("INSERT OR REPLACE INTO settings(name,value) VALUES (?,?)").run(
        "agentRelease." + id,
        JSON.stringify(result),
      );
    } catch {
      return;
    }
  }
}
