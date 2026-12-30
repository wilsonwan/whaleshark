import { lstat, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setImmediate, setTimeout as delay } from "node:timers/promises";
import { piSessionFolder } from "../pi-program.ts";
import { isWithin, systemSessionClock } from "../timeline.ts";
import { NativeCache, type CacheLocation } from "./native-cache.ts";
import { foldersOf, UsageFiles } from "./native-files.ts";
import type { NativeUsage } from "./native-log.ts";
import { markers, readFileUsage, type Stamp } from "./native-reader.ts";
import { AgentRows } from "./native-rows.ts";
import { forgetRows, mergedRows } from "./native-blocks.ts";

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
  readonly data = new AgentRows();
  loaded = false;
  persist = false;
  checked = Promise.resolve();
  updated = 0;
  active?: Promise<void>;

  constructor(agent: string, root: string) {
    this.agent = agent;
    this.root = root;
  }
}

export class NativeHistory {
  permissionRevision = 0;
  #readings: Map<string, Reading>;
  #configured?: (agent: string) => Promise<Iterable<string>>;
  #answer: UsageAnswer;
  #files = new UsageFiles();
  #cache?: NativeCache;
  #merged?: { groups: NativeUsage[][]; rows: NativeUsage[] };

  constructor(
    home = homedir(),
    env: NodeJS.ProcessEnv = process.env,
    configured?: (agent: string) => Promise<Iterable<string>>,
    answer: UsageAnswer = () => undefined,
    location?: CacheLocation,
  ) {
    this.#configured = configured;
    this.#answer = answer;
    if (location) this.#cache = new NativeCache(location, (agent) => answer(agent) === true);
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
    this.permissionRevision++;
    this.#merged = undefined;
    const reading = this.#readings.get(agent);
    if (!reading) return;
    reading.refused.abort();
    forgetRows(reading.data.rows);
    this.#cache?.forget(agent);
    this.#readings.set(agent, new Reading(agent, reading.root));
  }

  close() {
    this.permissionRevision++;
    for (const reading of this.#readings.values()) {
      reading.refused.abort();
      forgetRows(reading.data.rows);
    }
    this.#readings.clear();
    this.#merged = undefined;
    this.#cache?.close();
  }

  async refresh() {
    await Promise.all(this.#allowed("usage").map((reading) => this.#refresh(reading, "usage")));
  }

  /** `folders` also reads agents that were not answered, so it never goes into a usage report. */
  async snapshot(use: keyof typeof mayRead = "usage") {
    const allowed = this.#allowed(use);
    const old = allowed.filter(
      ({ updated, data }) =>
        !isWithin(systemSessionClock, updated, 3000) || (use === "usage" && data.changes.size > 0),
    );
    if (old.length) {
      const underway = allowed.some(({ active }) => active !== undefined);
      const all = Promise.all(old.map((reading) => this.#refresh(reading, use)));
      const hasRows = () => this.#allowed(use).some(({ data }) => data.rows.length);
      if (!underway || !hasRows()) {
        const checked = Promise.all(old.map((reading) => reading.checked));
        await Promise.race([
          checked.then(() => (hasRows() ? undefined : all)),
          delay(750, undefined, { ref: false }),
        ]);
      }
    }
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
    const groups = this.#allowed(use)
      .map(({ data }) => data.rows)
      .filter((rows) => rows.length);
    if (groups.length < 2) {
      this.#merged = undefined;
      return groups[0] ?? [];
    }
    const last = this.#merged;
    if (
      last &&
      last.groups.length === groups.length &&
      groups.every((rows, i) => last.groups[i] === rows)
    )
      return last.rows;
    const rows = groups.flat().sort((a, b) => a.at - b.at);
    mergedRows(rows, groups);
    this.#merged = { groups, rows };
    return rows;
  }

  async #roots({ agent, root }: Reading) {
    const extra = await this.#configured?.(agent).catch(() => []);
    return new Set([root, ...(extra ?? [])]);
  }

  #refresh(reading: Reading, use: keyof typeof mayRead) {
    if (use === "usage") reading.persist = true;
    if (!reading.active) {
      let checked!: () => void;
      reading.checked = new Promise((resolve) => {
        checked = resolve;
      });
      reading.active = this.#scan(reading, checked).finally(() => {
        reading.active = undefined;
        reading.updated = Date.now();
        reading.persist = false;
        checked();
      });
    }
    return reading.active;
  }

  async #scan(reading: Reading, checked: () => void) {
    const { agent, data } = reading;
    const { signal } = reading.refused;
    const writable = () => reading.persist && !signal.aborted;
    const since = Date.now() - 91 * 86400000;
    const [files, restored] = await Promise.all([
      this.#roots(reading).then((roots) => this.#files.list(agent, roots, since, signal)),
      !reading.loaded && this.#answer(agent) === true
        ? this.#cache?.load(agent, signal, undefined, writable)
        : undefined,
    ]);
    if (signal.aborted) return;
    reading.loaded = true;
    const previous = data.rows;
    const changed = await data.prepare(files, since, signal, restored);
    if (signal.aborted) return;
    const read = async (path: string, stamp: Stamp, restoreOrder = false) => {
      try {
        const { file, continued } = await readFileUsage(
          agent,
          path,
          stamp,
          since,
          signal,
          data.files.get(path),
          data.has,
          this.#cache?.expiryPages(agent, path, writable),
          restoreOrder,
        );
        if (!signal.aborted) data.put(path, file, continued, since, restoreOrder);
      } catch {
        data.drop(path);
      }
    };
    if (changed.size) {
      checked();
      await setImmediate();
      let start = performance.now();
      for (const [path, stamp] of changed) {
        if (signal.aborted) return;
        await read(path, stamp);
        if (reading.persist && !data.unindexed.size && data.changes.size >= 64)
          await this.#save(reading);
        if (performance.now() - start >= 4) {
          await setImmediate();
          start = performance.now();
        }
      }
      if (signal.aborted) return;
      await data.finish(files, signal);
    }
    const restore = async (paths: string[]) => {
      if (!paths.length) return;
      checked();
      for (const path of paths) {
        if (signal.aborted) return;
        await read(path, data.files.get(path)!.stamp, true);
      }
      await data.finish(files, signal);
    };
    if (!reading.persist && data.unindexed.size && previous !== data.rows)
      await restore(data.orderConflicts(false));
    if (!reading.persist) await this.#cache?.expire(agent, data.changes, since, signal);
    if (reading.persist && !signal.aborted) {
      if (data.unindexed.size && (previous !== data.rows || data.changes.size))
        await restore(
          this.#cache?.canSave(agent) ? [...data.unindexed] : data.orderConflicts(true),
        );
      await this.#save(reading);
    }
  }

  async #save({ agent, data, refused }: Reading) {
    if (refused.signal.aborted || this.#answer(agent) !== true) return;
    await this.#cache?.save(agent, data.changes, refused.signal);
    data.changes.clear();
  }
}
