import { useEffect, useSyncExternalStore } from "react";
import { agentRunning, useFromSource, useSource, type Missions } from "../../sessions";
import { onePerProject } from "../library-store";
import type { ProjectUsage } from "./figures";

const pauseMs = 10_000;

export interface ShownUsage {
  /** What was read last, also while it is read again. */
  report: ProjectUsage | undefined;
  failure: string;
}

class UsageReading {
  readonly #store: Missions;
  readonly #params: { id: string; thread?: string };
  readonly #listeners = new Set<() => void>();
  #shown: ShownUsage = { report: undefined, failure: "" };
  #asked = 0;
  readAt = 0;

  constructor(store: Missions, params: { id: string; thread?: string }) {
    this.#store = store;
    this.#params = params;
  }

  snapshot = () => this.#shown;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  #publish(next: ShownUsage) {
    this.#shown = next;
    for (const listener of this.#listeners) listener();
  }

  read = async () => {
    const { hasUsage, connection } = this.#store.snapshot();
    if (!hasUsage || connection === undefined) return;
    const asked = ++this.#asked;
    this.readAt = Date.now();
    if (this.#shown.failure) this.#publish({ ...this.#shown, failure: "" });
    try {
      const report = await this.#store.call("missions.usage", this.#params);
      if (asked === this.#asked) this.#publish({ report, failure: "" });
    } catch (problem) {
      if (asked !== this.#asked || this.#store.snapshot().connection !== connection) return;
      const failure = problem instanceof Error ? problem.message : "Could not read what was used.";
      this.#publish({ ...this.#shown, failure });
    }
  };

  retry = () => void this.read();
}

const readingsOf = onePerProject((store, id) => {
  const threads = new Map<string | undefined, UsageReading>();
  return (thread?: string) => {
    const known = threads.get(thread);
    if (known) return known;
    const made = new UsageReading(store, { id, ...(thread !== undefined && { thread }) });
    threads.set(thread, made);
    return made;
  };
});

/** Reads what a project used when it is shown, and again on each new connection. */
export function useUsage(
  store: Missions,
  id: string,
  thread?: string,
): ShownUsage & { reading: UsageReading } {
  const reading = readingsOf(store, id)(thread);
  const prices = useFromSource((state) =>
    JSON.stringify(
      (state?.filter === undefined ? [state?.settings] : state.machines.map((m) => m.settings)).map(
        (settings) => [settings?.priceOverrides, settings?.modelAliases],
      ),
    ),
  );
  const connection = useSyncExternalStore(
    store.subscribe,
    () => {
      const state = store.snapshot();
      return state.hasUsage ? state.connection : undefined;
    },
    () => undefined,
  );
  useEffect(() => {
    if (connection !== undefined) void reading.read();
  }, [reading, connection, prices]);
  return {
    ...useSyncExternalStore(reading.subscribe, reading.snapshot, reading.snapshot),
    reading,
  };
}

/** Reads once for turns that end within ten seconds of the previous reading. */
export function useReadAfterTurns(reading: UsageReading, machine: string, mission: string) {
  const source = useSource();
  useEffect(() => {
    const active = () => {
      const ids = new Set<string>();
      for (const row of source.getState()?.sessions ?? [])
        if (row.machine === machine && row.mission?.id === mission && agentRunning(row))
          ids.add(row.id);
      return ids;
    };
    let before = active();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = source.subscribe(() => {
      const now = active();
      const hasEnded = [...before].some((id) => !now.has(id));
      before = now;
      if (!hasEnded) return;
      clearTimeout(timer);
      const last = reading.readAt;
      const wait = Math.max(0, last + pauseMs - Date.now());
      timer = setTimeout(() => {
        if (last === reading.readAt) void reading.read();
      }, wait);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [source, machine, mission, reading]);
}
