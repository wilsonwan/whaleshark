import type { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { programDir } from "@whaleshark/server-release";
import { setupMethods, type SetupRun } from "@whaleshark/protocol";
import { z } from "zod";
import type { AgentAdapter } from "../adapter.ts";
import type { SessionClock } from "../timeline.ts";
import { day } from "./releases.ts";

const history = z.object({
  remaining: z.array(z.string()).default([]),
  last: z.number().nullable(),
  revisit: z.number().optional(),
  failures: z.array(
    z.object({
      run: setupMethods["agents.setupRuns"].result.shape.runs.element,
      version: z.string().nullable(),
      attempts: z.number().optional(),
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
  busy: (except?: string) => boolean;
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

  eligible(agent: string, version: string, eligibleAt: number) {
    const failure = this.#history.failures.find(
      (entry) => entry.run.agent === agent && entry.version === version,
    );
    if ((failure?.attempts ?? 0) >= 2) return false;
    const due = Math.max(eligibleAt, failure?.run.ended != null ? failure.run.ended + day : 0);
    if (due <= this.#options.clock.now()) return true;
    this.#history.revisit = Math.min(this.#history.revisit ?? due, due);
    return false;
  }

  ended(
    run: SetupRun & { log?: string },
    version: string | null,
    automatic: boolean,
    release?: string,
  ) {
    const failures = this.#history.failures.filter((entry) => entry.run.agent !== run.agent);
    if (automatic && (run.state === "failed" || run.state === "timed-out")) {
      const prior = this.#history.failures.find(
        (entry) => entry.run.agent === run.agent && entry.version === release,
      );
      failures.push({
        version: release ?? version,
        run,
        ...(release && { attempts: (prior?.attempts ?? 0) + 1 }),
      });
    } else if (run.state !== "succeeded" || failures.length === this.#history.failures.length)
      return;
    this.#history.failures = failures;
    this.#save();
  }

  postpone(agent: string) {
    this.#history.remaining.push(agent);
    this.#save();
  }

  get idle() {
    return this.canLaunch();
  }

  canLaunch(except?: string) {
    const { home, busy, enabled } = this.#options;
    return (
      !this.#closed &&
      enabled() &&
      !busy(except) &&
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
        : Math.max(60_000, Math.min(last + day, this.#history.revisit ?? Infinity) - clock.now());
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
        this.#history.revisit = undefined;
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
