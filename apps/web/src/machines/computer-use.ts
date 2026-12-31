import { useSyncExternalStore } from "react";
import { computerUseFeature, type ComputerUse } from "@whaleshark/protocol";
import {
  hasFeature,
  ready,
  useConnection,
  useSource,
  type ConnectionStatus,
  type SessionSource,
} from "../sessions";

const warnings = new WeakMap<ConnectionStatus, string>();

export function warningWords(reading: ComputerUse) {
  if (reading.lowDisk && reading.lowMemory) return "Disk and memory almost full";
  if (reading.lowDisk) return "Disk almost full";
  if (reading.lowMemory) return "Memory almost full";
  return undefined;
}

export function rememberWarning(connection: ConnectionStatus, warning: string | undefined) {
  if (warning) warnings.set(connection, warning);
  else warnings.delete(connection);
}

export function computerWarning(connection: ConnectionStatus | undefined) {
  return connection && warnings.get(connection);
}

function monitor(source: SessionSource, connection: ConnectionStatus) {
  const listeners = new Set<() => void>();
  let reading: ComputerUse | undefined;
  let pending = false;
  let timer: number | undefined;
  async function update() {
    if (document.hidden || pending) return;
    pending = true;
    const result = await source.computerUse();
    pending = false;
    if (!listeners.size) return;
    reading = result.ok ? result.value : undefined;
    rememberWarning(connection, reading && warningWords(reading));
    timer = window.setTimeout(() => void update(), 2000);
    for (const listener of listeners) listener();
  }
  function visibility() {
    window.clearTimeout(timer);
    void update();
  }
  return {
    snapshot: () => reading,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      if (listeners.size === 1) {
        document.addEventListener("visibilitychange", visibility);
        void update();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        reading = undefined;
        window.clearTimeout(timer);
        document.removeEventListener("visibilitychange", visibility);
      };
    },
  };
}

const monitors = new WeakMap<ConnectionStatus, ReturnType<typeof monitor>>();
const idle = () => () => {};
const empty = () => undefined;

export function useComputerReading(enabled: boolean) {
  const source = useSource();
  const connection = useConnection();
  let active: ReturnType<typeof monitor> | undefined;
  if (enabled && ready(connection) && hasFeature(connection, computerUseFeature)) {
    active = monitors.get(connection) ?? monitor(source, connection);
    monitors.set(connection, active);
  }
  return useSyncExternalStore(active?.subscribe ?? idle, active?.snapshot ?? empty);
}
