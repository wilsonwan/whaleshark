import { iconTypes, letterIcon, type FolderMark, type Params } from "@whaleshark/protocol";
import type { RequestOutcome } from "../desktop/server";
import type { ConnectionStatus } from "../sessions";

export const maxIconRequests = 4;

/** How old the icon of a shown project may get before it is asked for again. */
export const iconRefreshMs = 5 * 60_000;

/** How old it may be when the user comes back to the window. */
export const iconReturnMs = 60_000;

export const maxHiddenIcons = 100;

const knownTypes: readonly string[] = iconTypes;

type Choice = FolderMark | string | undefined;

interface Held {
  choice: Choice;
  listeners: Set<() => void>;
  icon: { version: string; url: string } | null;
  asked: { connection: number; at: number } | undefined;
}

export interface ProjectIcons {
  read: (project: string) => FolderMark | string | null;
  /** Keeps the project's icon current until the returned function is called. */
  watch: (project: string, listener: () => void) => () => void;
  changed(project: string): void;
  sync(status: ConnectionStatus): void;
  clear(): void;
  close(): void;
}

export function createProjectIcons(
  ask: (params: Params<"projects.icon">) => Promise<RequestOutcome<"projects.icon">>,
  choiceOf: (project: string) => Choice,
): ProjectIcons {
  const held = new Map<string, Held>();
  const queue = new Set<string>();
  let connection: number | undefined;
  let running = 0;
  let stopRefreshing: (() => void) | undefined;

  function refresh(olderThan: number) {
    if (connection === undefined) return;
    for (const [project, { listeners, asked, choice }] of held) {
      if (!listeners.size || choice === letterIcon || typeof choice === "object") continue;
      if (asked?.connection !== connection || Date.now() - asked.at >= olderThan)
        queue.add(project);
    }
    drain();
  }

  function drain() {
    for (const project of queue) {
      if (connection === undefined || running >= maxIconRequests) return;
      queue.delete(project);
      const entry = held.get(project);
      if (entry?.listeners.size) void load(project, entry, connection);
    }
  }

  async function load(project: string, entry: Held, on: number) {
    running++;
    const request = { connection: on, at: Date.now() };
    entry.asked = request;
    try {
      const version = entry.icon?.version;
      const outcome = await ask({ project, types: [...iconTypes], ...(version && { version }) });
      if (
        outcome.outcome === "result" &&
        connection === on &&
        held.get(project) === entry &&
        entry.asked === request
      )
        take(entry, outcome.result.icon);
    } finally {
      running--;
      drain();
    }
  }

  function take(
    entry: Held,
    icon: Extract<RequestOutcome<"projects.icon">, { outcome: "result" }>["result"]["icon"],
  ) {
    if (icon && icon.version === entry.icon?.version) return;
    const next =
      icon?.data !== undefined && knownTypes.includes(icon.type)
        ? { version: icon.version, url: `data:${icon.type};base64,${icon.data}` }
        : null;
    if (next === entry.icon) return;
    entry.icon = next;
    for (const listener of entry.listeners) listener();
  }

  function trim() {
    let hidden = [...held.values()].filter((entry) => !entry.listeners.size).length;
    for (const [project, entry] of held) {
      if (hidden <= maxHiddenIcons) return;
      if (entry.listeners.size) continue;
      held.delete(project);
      hidden--;
    }
  }

  const onReturn = () => refresh(iconReturnMs);

  function keepRefreshing() {
    const shown = [...held.values()].some((entry) => entry.listeners.size);
    if (connection === undefined || !shown) {
      stopRefreshing?.();
      stopRefreshing = undefined;
      return;
    }
    if (stopRefreshing) return;
    const timer = setInterval(() => refresh(iconRefreshMs), iconRefreshMs);
    window.addEventListener("focus", onReturn);
    stopRefreshing = () => {
      clearInterval(timer);
      window.removeEventListener("focus", onReturn);
    };
  }

  function stop() {
    connection = undefined;
    queue.clear();
    keepRefreshing();
  }

  return {
    read(project) {
      const choice = choiceOf(project);
      if (typeof choice === "object") return choice;
      if (choice === letterIcon) return null;
      return held.get(project)?.icon?.url ?? null;
    },
    watch(project, listener) {
      const entry: Held = held.get(project) ?? {
        choice: choiceOf(project),
        listeners: new Set(),
        icon: null,
        asked: undefined,
      };
      held.delete(project);
      held.set(project, entry);
      const own = () => listener();
      entry.listeners.add(own);
      keepRefreshing();
      refresh(iconRefreshMs);
      return () => {
        entry.listeners.delete(own);
        keepRefreshing();
        trim();
      };
    },
    changed(project) {
      const entry = held.get(project);
      if (!entry) return;
      const choice = choiceOf(project);
      if (entry.choice === choice) return;
      entry.choice = choice;
      queue.delete(project);
      entry.icon = null;
      entry.asked = undefined;
      for (const listener of entry.listeners) listener();
      refresh(iconRefreshMs);
    },
    sync(status) {
      const next =
        status.source === "server" &&
        status.live &&
        status.state.state === "connected" &&
        status.state.features.includes("project-icons")
          ? status.state.connection
          : undefined;
      if (next === connection) return;
      stop();
      if (next === undefined) return;
      connection = next;
      keepRefreshing();
      refresh(iconRefreshMs);
    },
    clear() {
      for (const entry of held.values()) {
        const shown = entry.icon !== null || entry.choice !== undefined;
        entry.icon = null;
        entry.choice = undefined;
        entry.asked = undefined;
        if (shown) for (const listener of entry.listeners) listener();
      }
    },
    close() {
      stop();
      held.clear();
    },
  };
}
