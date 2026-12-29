import type { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { programDir } from "@whaleshark/server-release";
import { setupMethods, type SetupRun } from "@whaleshark/protocol";
import { z } from "zod";
import type { AgentAdapter } from "../adapter.ts";
import type { SessionClock } from "../timeline.ts";

const day = 24 * 60 * 60_000;
const history = z.object({
  remaining: z.array(z.string()).default([]),
  last: z.number().nullable(),
  failures: z.array(
    z.object({
      run: setupMethods["agents.setupRuns"].result.shape.runs.element,
      version: z.string().nullable(),
    }),
  ),
});

interface Options {
  db: DatabaseSync;
  home: string;
  clock: SessionClock;
  adapters: readonly AgentAdapter[];
  enabled: () => boolean;
  /** Whether the person took the agent out of the list. */
  removed: (agent: string) => boolean;
  busy: () => boolean;
  attempt: (agent: string) => Promise<boolean>;
}

export class DailyUpdates {
  #options: Options;
  #history: z.output<typeof history>;
  #timer?: unknown;
  #closed = false;
  #running = false;

  constructor(options: Options) {
    this.#options = options;
    const row = options.db
      .prepare("SELECT value FROM settings WHERE name = 'agentUpdateHistory'")
      .get();
    this.#history = { last: null, failures: [], remaining: [] };
    if (row) {
      try {
        this.#history = history.parse(JSON.parse(String(row.value)));
      } catch {
        return;
      }
    }
  }

  #save() {
    try {
      this.#options.db
        .prepare("INSERT OR REPLACE INTO settings(name,value) VALUES ('agentUpdateHistory',?)")
        .run(JSON.stringify(this.#history));
    } catch {
      return;
    }
  }

  get failures() {
    return this.#history.failures.map(({ run }) => run);
  }

  failed(agent: string, version: string | null) {
    return this.#history.failures.some(
      (entry) => entry.run.agent === agent && entry.version === version,
    );
  }

  ended(run: SetupRun & { log?: string }, version: string | null, automatic: boolean) {
    const failures = this.#history.failures.filter((entry) => entry.run.agent !== run.agent);
    if (automatic && (run.state === "failed" || run.state === "timed-out"))
      failures.push({ version, run });
    else if (run.state !== "succeeded" || failures.length === this.#history.failures.length) return;
    this.#history.failures = failures;
    this.#save();
  }

  get idle() {
    const { home, busy, enabled } = this.#options;
    return (
      !this.#closed &&
      enabled() &&
      !busy() &&
      !existsSync(join(programDir({ home, env: process.env }), ".update"))
    );
  }

  schedule() {
    const { clock, enabled } = this.#options;
    clock.clearTimeout(this.#timer);
    if (this.#closed || this.#running || !enabled()) return;
    const { last } = this.#history;
    const delay =
      this.#history.remaining.length || last === null
        ? 60_000
        : Math.max(60_000, last + day - clock.now());
    this.#timer = clock.setTimeout(() => void this.#check(), delay);
  }

  async #check() {
    this.#running = true;
    try {
      const { clock, adapters, attempt, removed } = this.#options;
      const updates = (a: AgentAdapter) => !!a.setup?.install?.command && !removed(a.id);
      if (!this.idle) return;
      if (!this.#history.remaining.length) {
        this.#history.last = clock.now();
        this.#history.remaining = adapters.filter(updates).map((a) => a.id);
        this.#save();
      }
      while (this.#history.remaining.length && this.idle) {
        const agent = this.#history.remaining[0]!;
        const started =
          adapters.some((a) => a.id === agent && updates(a)) && (await attempt(agent));
        if (!started && !this.idle) return;
        this.#history.remaining.shift();
        this.#save();
        if (started) return;
      }
    } finally {
      this.#running = false;
      this.schedule();
    }
  }

  close() {
    this.#closed = true;
    this.#options.clock.clearTimeout(this.#timer);
  }
}
