import { customLimitsFeature, type CustomReading } from "@whaleshark/protocol";
import { useEffect, useReducer, useSyncExternalStore } from "react";
import { failed, hasFeature, type SessionSource } from "../sessions";
import { sameComputer, type Machine } from "./usage-memory";

interface Entry {
  machine: Machine;
  reading: CustomReading | null;
  error?: string;
}

const saved = new WeakMap<SessionSource, Entry>();
const listeners = new Set<() => void>();
let revision = 0;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function customSourceChanged(source: SessionSource) {
  saved.delete(source);
  revision++;
  for (const listener of listeners) listener();
}

function delay(reading: CustomReading | null) {
  if (reading?.state === "waiting") return 10_000;
  let ms = 300_000;
  if (reading?.state === "ok" && reading.readAt !== null) {
    for (const account of reading.accounts)
      for (const { resetsAt } of account.windows)
        if (resetsAt !== null && resetsAt > reading.readAt)
          ms = Math.min(ms, Math.max(1000, resetsAt - Date.now() + 1000));
  }
  return ms;
}

function supports(machine: Machine) {
  return hasFeature(machine.source.getConnection(), customLimitsFeature);
}

export function useCustomReadings(machines: Machine[], enabled: boolean, refresh: number) {
  const version = useSyncExternalStore(subscribe, () => revision);
  const [, update] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const stops = machines.filter(supports).map((machine) => {
      const { source } = machine;
      let timer: ReturnType<typeof setTimeout>;
      async function read(force: boolean) {
        if (!supports(machine)) return;
        const result = await source
          .customLimits(force ? { refresh: true } : {})
          .catch(() => failed<never>("Cannot read custom limits."));
        if (!live || revision !== version) return;
        const prior = saved.get(source);
        const reading = result.ok
          ? result.value.source
          : prior && sameComputer(prior.machine, machine)
            ? prior.reading
            : null;
        saved.set(source, {
          machine,
          reading,
          error: result.ok ? undefined : result.failure.message,
        });
        update();
        timer = setTimeout(() => void read(false), delay(reading));
      }
      void read(refresh > 0);
      return () => clearTimeout(timer);
    });
    return () => {
      live = false;
      for (const stop of stops) stop();
    };
  }, [machines, enabled, refresh, version]);
  return customReadings(enabled ? machines : []);
}

export function customReadings(machines: Machine[]) {
  const entries: Entry[] = [];
  const pending = new Set<string>();
  for (const machine of machines.filter(supports)) {
    const entry = saved.get(machine.source);
    if (!entry || !sameComputer(entry.machine, machine)) pending.add(machine.id);
    else if (entry.reading || entry.error) {
      entries.push({ ...entry, machine });
      if (entry.reading?.state === "waiting") pending.add(machine.id);
    }
  }
  return { entries, pending };
}

export type CustomEntries = ReturnType<typeof useCustomReadings>["entries"];
