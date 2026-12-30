import { failed } from "./project-actions";
import { stale, uncertain, type Target, type Directory } from "../mcp/source";
import type { Notification } from "@whaleshark/protocol";
import { noMachine } from "../desktop/server";
import type { MachineSummary } from "../machines/interface";
import type { MachinesStore } from "../machines/store";
import type {
  ConnectionStatus,
  SessionSource,
  SourceChange,
  SourceMachine,
  SourceState,
} from "./data";
import { defaultMachine } from "./default-machine";
import { FollowSlots } from "./follow-slots";
import { mergedArchive, type ArchivePart } from "./merged-archive";
import { searchParts, type SearchInside } from "./conversation-search";
import { noticeField } from "../notifications";
import { ready } from "./ready";
import { bind, routed } from "./routing";
import { createServerSource } from "./server-source";
import { startersAcross } from "./across";
import { splitId, translated } from "./whole-id";

const absent: ConnectionStatus = {
  source: "server",
  state: noMachine,
  machine: null,
  live: false,
  tooOld: false,
};

type Receive = (item: Notification, first: boolean) => void;
interface Part extends ArchivePart {
  directory?: { raw: Directory; qualified: Directory };
  stop: () => void;
  stopNotifications?: () => void;
}
function sameFields<T extends object>(a: T, b: T) {
  const keys = Object.keys(a) as (keyof T)[];
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

function listen<T>(listeners: Set<T>) {
  return (listener: T) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
}

export function mergedSource(
  store: MachinesStore,
  create: (machine: MachineSummary, slots: FollowSlots) => SessionSource = ({ id }, slots) =>
    createServerSource(store.desktop.server(id), true, slots, id),
) {
  const slots = new FollowSlots();
  const withStarter = startersAcross();
  const parts = new Map<string, Part>();
  function translatedDirectory(part: Part, raw: Directory) {
    if (part.directory?.raw !== raw) {
      const qualified = {
        servers: raw.servers,
        switches: raw.switches.map((row) =>
          row.scope === "project" ? { ...row, id: part.translate.key(row.id) } : row,
        ),
      };
      part.directory = { raw, qualified };
    }
    return part.directory.qualified;
  }
  let nextView = 0;
  const views = new Map<string, SessionSource>();
  let rows: readonly MachineSummary[] = [];
  let filter: string | null = null;
  let state: SourceState | undefined;
  let closed = false;
  const listeners = new Set<(change: SourceChange) => void>();
  const connections = new Set<() => void>();
  const notifications = new Set<Receive>();
  let pending: { part: Part; item: Notification; first: boolean }[] = [];
  const removedProjects = new Set<string>();
  const removedOnServer = new Set<string>();
  const deleted = new Set<string>();
  const removed = new Set<string>();
  const retired = new Set<string>();
  let frame: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const included = () =>
    rows.flatMap((row) => {
      const part = parts.get(row.id);
      return part && (!filter || row.id === filter) ? [part] : [];
    });
  const archive = mergedArchive(included, schedule);
  function connection(id: string) {
    return state?.machines.find((machine) => machine.id === id)?.connection ?? absent;
  }
  function cancel() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    clearTimeout(timer);
    frame = timer = undefined;
  }
  function schedule() {
    if (closed || timer !== undefined) return;
    const visible = typeof requestAnimationFrame === "function" && !globalThis.document?.hidden;
    if (visible) frame = requestAnimationFrame(flush);
    timer = setTimeout(flush, visible ? 100 : 0);
  }
  function flush() {
    cancel();
    if (closed) return;
    const before = state;
    const machines: SourceMachine[] = rows.map((row) => {
      const { id, serverId, name, icon, active, kind, state } = row;
      const part = parts.get(id);
      const data = part?.source.getState();
      const connection = part?.source.getConnection() ?? {
        source: "server" as const,
        state,
        live: false,
        tooOld: false,
        machine: null,
      };
      const machine: SourceMachine = {
        id,
        ...(serverId !== undefined && { serverId }),
        name,
        ...(icon && { icon }),
        kind,
        active,
        connection,
        ...(part && data?.mcp && { mcp: translatedDirectory(part, data.mcp) }),
        settings: data?.settings ?? null,
        archivedCount: data?.archivedCount ?? null,
      };
      const previous = before?.machines.find((row) => row.id === id);
      return previous && sameFields(previous, machine) ? previous : machine;
    });
    const projects = [];
    const sessions = [];
    const oldProjects = new Map(before?.projects.map((row) => [row.id, row]));
    const oldSessions = new Map(before?.sessions.map((row) => [row.id, row]));
    const changedProjects = [];
    const changedSessions = [];
    let archivedCount: number | null = 0;
    for (const machine of machines) {
      const part = parts.get(machine.id);
      if (!part) continue;
      if (!filter || filter === machine.id) {
        archivedCount =
          machine.archivedCount === null || archivedCount === null
            ? null
            : archivedCount + machine.archivedCount;
      }
      const data = part.source.getState();
      if (!data) continue;
      for (const row of data.projects) {
        const project = part.translate.project(row);
        projects.push(project);
        if (oldProjects.get(project.id) !== project) changedProjects.push(project);
        oldProjects.delete(project.id);
      }
      for (const row of data.sessions) {
        const session = withStarter(part.translate.session(row), machines);
        sessions.push(session);
        if (oldSessions.get(session.id) !== session) changedSessions.push(session);
        oldSessions.delete(session.id);
        removed.delete(session.id);
      }
    }
    for (const key of oldProjects.keys()) removedProjects.add(key);
    for (const key of oldSessions.keys()) removed.add(key);
    const settings =
      machines.find((m) => m.id === defaultMachine(filter, machines))?.settings ?? null;
    const archived = archive.snapshot();
    const mcp = machines.find((row) => row.id === filter)?.mcp;
    state = {
      machines,
      filter,
      ...(mcp && { mcp }),
      settings,
      archived,
      archivedCount,
      projects,
      sessions,
    };
    const change: SourceChange = {
      machines,
      retired: [...retired],
      ...(before?.mcp !== mcp && { mcp: mcp ?? null }),
      projects: changedProjects,
      sessions: changedSessions,
      removedProjects: [...removedProjects],
      ...(removedOnServer.size > 0 && { removedOnServer: [...removedOnServer] }),
      ...(deleted.size && { deletedSessions: [...deleted] }),
      removedSessions: [...removed],
      ...(settings !== before?.settings && { settings }),
      ...(archivedCount !== before?.archivedCount && { archivedCount }),
      archived,
    };
    removedProjects.clear();
    removedOnServer.clear();
    deleted.clear();
    removed.clear();
    retired.clear();
    for (const listener of listeners) listener(change);
    if (
      before?.filter !== filter ||
      before?.machines.length !== machines.length ||
      machines.some((machine, i) => machine.connection !== before.machines[i]?.connection)
    )
      for (const listener of connections) listener();
    const queue = pending;
    pending = [];
    for (const { part, item, first } of queue) {
      if (!part.retired.aborted) for (const listener of notifications) listener(item, first);
    }
  }
  function watch(part: Part) {
    if (!notifications.size || part.stopNotifications) return;
    part.stopNotifications = part.source.subscribeNotifications((item, first) => {
      if (part.retired.aborted) return;
      const field = noticeField(item);
      const subject = { [field]: part.translate.key(item[field]!) };
      pending.push({ part, item: { ...item, ...subject }, first });
      schedule();
    });
  }
  function activate(row: MachineSummary) {
    const source = create(row, slots);
    const controller = new AbortController();
    const translate = translated(row.id);
    const identities = new Map<string, object>();
    const off = source.subscribe((change) => {
      for (const id of change.removedProjects) {
        identities.delete(id);
        removedProjects.add(translate.key(id));
      }
      for (const id of change.removedOnServer ?? []) removedOnServer.add(translate.key(id));
      if (change.deletedSessions?.length && (!filter || filter === row.id)) archive.refreshSearch();
      for (const id of change.deletedSessions ?? []) deleted.add(translate.key(id));
      for (const id of change.removedSessions) removed.add(translate.key(id));
      schedule();
    });
    let live = ready(source.getConnection());
    const stopConnection = source.subscribeConnection(() => {
      const next = ready(source.getConnection());
      if (live !== next && (!filter || filter === row.id)) archive.refreshSearch();
      live = next;
      schedule();
    });
    const part: Part = {
      source,
      translate,
      projectIdentity(id) {
        if (removedProjects.has(translate.key(id))) return;
        let identity = identities.get(id);
        if (!identity) {
          identity = {};
          identities.set(id, identity);
        }
        return identity;
      },
      name: row.name,
      retired: controller.signal,
      ready: () => !controller.signal.aborted && ready(source.getConnection()),
      stop() {
        off();
        stopConnection();
        part.stopNotifications?.();
        controller.abort();
        source.close?.();
      },
    };
    parts.set(row.id, part);
    watch(part);
  }
  function sync() {
    const list = store.get();
    if (!list.loaded) return;
    const next = list.machines;
    const selected = next.find((row) => row.selection !== undefined)?.id ?? null;
    let reset = filter !== selected;
    let now =
      reset ||
      !state ||
      next.length !== rows.length ||
      next.some((row, i) => row.id !== rows[i]?.id);
    for (const row of rows) {
      const replacement = next.find((m) => m.id === row.id);
      if (!replacement || replacement.route !== row.route || (row.active && !replacement.active)) {
        retired.add(row.id);
        parts.get(row.id)?.stop();
        parts.delete(row.id);
        views.delete(row.id);
        now = true;
        if (!filter || filter === row.id) reset = true;
      }
      if (row.name !== replacement?.name || row.serverId !== replacement.serverId) now = true;
    }
    rows = next;
    filter = selected;
    for (const row of rows) {
      const part = parts.get(row.id);
      if (part) part.name = row.name;
      else if (row.active) {
        activate(row);
        const inactive = views.get(row.id);
        if (inactive) views.set(row.id, createView(row.id, inactive.routeKey));
        if (!selected || selected === row.id) reset = true;
        now = true;
      }
    }
    if (reset) archive.reset();
    if (now) flush();
    else if (rows.some((row) => !row.active)) schedule();
  }

  const directory = {
    getState: () => state,
    subscribe: listen(listeners),
    getConnection: () => connection(defaultMachine(filter, rows)),
    subscribeConnection: listen(connections),
    subscribeNotifications(listener: Receive) {
      notifications.add(listener);
      for (const part of parts.values()) watch(part);
      return () => {
        notifications.delete(listener);
        if (!notifications.size)
          for (const part of parts.values()) {
            part.stopNotifications?.();
            part.stopNotifications = undefined;
          }
      };
    },
    retain(ids: readonly string[]) {
      const groups = new Map<string, string[]>();
      for (const whole of ids) {
        const parsed = splitId(whole);
        if (!parsed || !parts.has(parsed.machine)) continue;
        const group = groups.get(parsed.machine) ?? [];
        group.push(parsed.id);
        groups.set(parsed.machine, group);
      }
      for (const [id, part] of parts) part.source.retain(groups.get(id) ?? []);
    },
    loadArchived: (retryFailed?: boolean) => archive.loadArchived(retryFailed),
    searchArchived: (text: string) => archive.searchArchived(text),
    searchInside: ((...asked) => searchParts(included())(...asked)) as SearchInside,
  };
  const known = (id: string) => rows.some((row) => row.id === id);
  const merged = routed(directory, (id) => parts.get(id), known, flush);
  function forMachine(id: string): SessionSource {
    const existing = views.get(id);
    if (existing) return existing;
    const view = createView(id);
    if (known(id) || id === "local") views.set(id, view);
    return view;
  }
  function createView(id: string, routeKey = id + "/" + ++nextView): SessionSource {
    const part = parts.get(id);
    let previous: SourceState | undefined;
    let snapshot: SourceState | undefined;
    function getState() {
      if (part?.retired.aborted || !state) return undefined;
      if (state !== previous) {
        previous = state;
        const settings = state.machines.find((machine) => machine.id === id)?.settings ?? null;
        const mcp = state.machines.find((machine) => machine.id === id)?.mcp;
        snapshot =
          settings === state.settings && mcp === state.mcp ? state : { ...state, settings, mcp };
      }
      return snapshot;
    }
    const scoped = routed(
      {
        ...directory,
        getState,
        getConnection: () =>
          part?.retired.aborted ? absent : (part?.source.getConnection() ?? connection(id)),
      },
      (machine) => (machine === id ? part : undefined),
      (machine) => machine === id && known(machine),
      flush,
    );
    let lastSessions: SourceState["sessions"] | undefined;
    let translatedSessions: SourceState["sessions"] = [];
    let lastArchived: SourceState["archived"] | undefined;
    let translatedArchived: SourceState["archived"];
    function readOwner(expected: ConnectionStatus) {
      if (!part?.ready() || connection(id) !== expected || part.source.getConnection() !== expected)
        return;
      const data = part.source.getState();
      if (!data) return;
      return {
        settings: data.settings,
        get projects() {
          return data.projects.map(part.translate.project);
        },
        get archived() {
          if (lastArchived !== data.archived) {
            lastArchived = data.archived;
            translatedArchived = {
              ...data.archived,
              sessions: data.archived.sessions.map(part.translate.session),
            };
          }
          return translatedArchived;
        },
        get sessions() {
          if (lastSessions !== data.sessions) {
            lastSessions = data.sessions;
            translatedSessions = data.sessions.map(part.translate.session);
          }
          return translatedSessions;
        },
      };
    }
    function ownerTarget(target: Target) {
      const raw = part?.source.getState()?.mcp;
      if (
        part?.ready() &&
        raw &&
        target.connection === part.source.getConnection() &&
        target.directory === translatedDirectory(part, raw)
      )
        return { ...target, directory: raw };
    }
    function localProject(whole: string) {
      const parsed = splitId(whole);
      const project = part?.source.getState()?.projects.find((row) => row.id === parsed?.id);
      if (
        part &&
        parsed?.machine === id &&
        project &&
        getState()?.projects.includes(part.translate.project(project))
      )
        return parsed.id;
    }
    return {
      ...bind(scoped, id),
      canWriteTitles: (agent) => part?.source.canWriteTitles?.(agent) ?? false,
      webhooks: part?.source.webhooks,
      schedules: part?.source.schedules,
      missions: part?.source.missions,
      favorites: part?.source.favorites,
      currentMcp: (target, project) =>
        !!ownerTarget(target) && (project === undefined || !!localProject(project)),
      async scanMcp(target) {
        const owner = ownerTarget(target);
        if (!owner || !part?.source.scanMcp) return failed(stale);
        const result = await part.source.scanMcp(owner);
        return ownerTarget(target) ? result : failed(stale);
      },
      async repoMcp(target, whole) {
        const owner = ownerTarget(target);
        const project = localProject(whole);
        if (!owner || !project || !part?.source.repoMcp) return failed(stale);
        const result = await part.source.repoMcp(owner, project);
        return ownerTarget(target) && localProject(whole) ? result : failed(stale);
      },
      async importMcp(target, found) {
        const owner = ownerTarget(target);
        if (!owner || !part?.source.importMcp) return failed(stale);
        const result = await part.source.importMcp(owner, found);
        return part.retired.aborted ? failed(uncertain, "uncertain") : result;
      },
      canSignInMcp: part?.source.canSignInMcp,
      reloadDirectory: part?.source.reloadDirectory,
      async changeMcp(target, action) {
        const owner = ownerTarget(target);
        if (!owner || !part?.source.changeMcp) return failed(stale);
        if (action.method === "mcp.setSwitch" && action.params.scope === "project") {
          const project = localProject(action.params.id);
          if (!project) return failed(stale);
          action = { ...action, params: { ...action.params, id: project } };
        }
        const result = await part.source.changeMcp(owner, action);
        if (action.method === "mcp.add" && timer !== undefined) flush();
        return part.retired.aborted ? failed(uncertain, "uncertain") : result;
      },
      subscribe(listener) {
        let previous = getState()?.mcp;
        return directory.subscribe(({ mcp: _root, ...change }) => {
          const current = getState()?.mcp;
          const changed = current !== previous;
          previous = current;
          listener(changed ? { ...change, mcp: current ?? null } : change);
        });
      },
      forMachine,
      readOwner,
      machineId: id,
      routeKey,
    };
  }
  const root = { ...bind(merged, ""), forMachine };
  const stop = store.subscribe(sync);
  sync();
  function close() {
    closed = true;
    cancel();
    archive.reset();
    stop();
    for (const part of parts.values()) part.stop();
    slots.close();
    parts.clear();
    views.clear();
    listeners.clear();
    connections.clear();
    notifications.clear();
    pending = [];
    state = undefined;
  }
  return { ...merged, root, forMachine, close };
}
