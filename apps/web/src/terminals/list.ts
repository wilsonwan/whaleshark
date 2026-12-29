import { maxTerminals, type Terminal, type FolderCommand } from "@whaleshark/protocol";
import { plainText } from "../git/paths";
import { connectionId, type SessionSource, type Failure } from "../sessions";
import { asksFirst } from "../settings/confirmations";
import { inputQueue } from "./input";
import type { Change, TerminalPort } from "./source";

export function exitText(t: Terminal) {
  return t.exit?.signal
    ? "exited with signal " + plainText(t.exit.signal)
    : "exited with code " + t.exit?.code;
}

export const lostText = "This terminal was lost when the terminal host stopped.";

export interface Selection {
  id?: string;
  /** Called when a saved command was started or already ran, also after the list was left. */
  started?: (command: FolderCommand, terminal: Terminal) => void;
  inputs?: Map<Terminal, ReturnType<typeof inputQueue>>;
  stopWatching?: () => void;
  report?: (failure: Failure) => void;
}
export function sameTerminal(a: Terminal, b: Terminal) {
  return a.id === b.id && a.createdAt === b.createdAt && a.target.session === b.target.session;
}

export function terminalList(session: string, selection: Selection) {
  let port: TerminalPort | undefined;
  let revision = 0;
  const listeners = new Set<() => void>();
  const changed = () => {
    revision++;
    for (const listener of listeners) listener();
  };
  let records: Terminal[] = [];
  let listing = false;
  let listed = false;
  let starting = false;
  let pending = false;
  let uncertain = false;
  let createAfterList: "empty" | "always" | FolderCommand | undefined;
  let error: Failure | undefined;
  let startFailure: (Failure & { command: FolderCommand | undefined }) | undefined;
  let choseWhileStarting = false;
  let notice: Failure | undefined;
  let confirmation: Terminal | undefined;
  let announcement = { id: 0, text: "" };
  const announce = (text: string) => {
    announcement = { id: announcement.id + 1, text };
  };
  const changes = new Map<string, Terminal | null>();
  const selected = () => records.find((t) => t.id === selection.id) ?? records[0];

  const inputs = (selection.inputs ??= new Map<Terminal, ReturnType<typeof inputQueue>>());
  function drained(record: Terminal) {
    inputs.delete(record);
    if (!inputs.size) selection.stopWatching?.();
  }
  function input(record: Terminal, text: string) {
    const active = port;
    if (!active || !records.some((t) => sameTerminal(t, record) && t.state === "running")) return;
    const key = [...inputs.keys()].find((t) => sameTerminal(t, record)) ?? record;
    let queue = inputs.get(key);
    if (!queue) {
      queue = inputQueue(
        (data, signal) => active.input(record.id, data, signal),
        (failure) => selection.report?.(failure),
        () => drained(key),
      );
      inputs.set(key, queue);
    }
    queue.push(text);
    if (!queue.busy) inputs.delete(key);
  }

  function appeared(command: FolderCommand | undefined, before: Terminal[], next: Terminal[]) {
    return (
      command &&
      next.some(
        (t) => t.command?.line === command.line && !before.some((old) => sameTerminal(old, t)),
      )
    );
  }

  function replace(next: Terminal[]) {
    if (appeared(startFailure?.command, records, next)) {
      startFailure = undefined;
      announce("");
    }
    const index = records.findIndex((t) => t.id === selection.id);
    if (index >= 0 && !next.some((t) => t.id === selection.id))
      selection.id = next[Math.min(index, next.length - 1)]?.id;
    if (confirmation && !next.some((t) => sameTerminal(t, confirmation!) && t.state === "running"))
      confirmation = undefined;
    if (
      startFailure?.code === "too_many_terminals" &&
      records.some((t) => !next.some((n) => sameTerminal(n, t)))
    )
      startFailure = undefined;
    for (const record of next) {
      const old = records.find((t) => t.id === record.id);
      if (!old || old.state === record.state) continue;
      if (record.state === "exited") announce(plainText(record.name) + " " + exitText(record));
      if (record.state === "lost") announce(plainText(record.name) + " was lost.");
    }
    for (const [old, queue] of inputs) {
      if (!next.some((t) => sameTerminal(t, old) && t.state === "running")) queue.stop();
    }
    records = next;
    if (listed) selection.id = selected()?.id;
  }

  function update(map: Map<string, Terminal>, id: string, record: Terminal | null) {
    if (record) map.set(id, record);
    else map.delete(id);
  }
  function event(change: Change) {
    if (change === null) {
      void refresh();
      return;
    }
    if (typeof change !== "string" && change.target.session !== session) return;
    const id = typeof change === "string" ? change : change.id;
    const record = typeof change === "string" ? null : change;
    if (record && createAfterList === "empty") createAfterList = undefined;
    if (listing || starting) {
      if (changes.size < maxTerminals || changes.has(id)) changes.set(id, record);
      else uncertain = true;
    }
    if (!listed) return;
    const map = new Map(records.map((t) => [t.id, t]));
    if (!record && !map.has(id)) return;
    update(map, id, record);
    if (map.size > maxTerminals) {
      void refresh();
      return;
    }
    replace([...map.values()]);
    changed();
  }
  async function refresh() {
    if (!port) return;
    if (listing || starting) {
      pending = true;
      return;
    }
    const active = port;
    listing = true;
    error = undefined;
    pending = false;
    changes.clear();
    uncertain = false;
    changed();
    const result = await active.list();
    if (port !== active) return;
    listing = false;
    if (!result.ok) {
      error = result.failure;
      if (typeof createAfterList !== "object") createAfterList = undefined;
    } else if (!uncertain) {
      const map = new Map(
        result.value.terminals.filter((t) => t.target.session === session).map((t) => [t.id, t]),
      );
      if (map.size && createAfterList === "empty") createAfterList = undefined;
      for (const [id, record] of changes) update(map, id, record);
      if (map.size > maxTerminals) uncertain = true;
      else {
        listed = true;
        replace([...map.values()]);
      }
    }
    changes.clear();
    if (pending || uncertain) {
      void refresh();
      return;
    }
    if (!result.ok) return changed();
    const request = createAfterList;
    createAfterList = undefined;
    if (request && (request !== "empty" || !records.length))
      void create(typeof request === "object" ? request : undefined);
    else changed();
  }
  async function create(command?: FolderCommand) {
    if (!port || starting) return;
    if (listing || error || !listed) {
      createAfterList = command ?? "always";
      if (!listing) void refresh();
      return;
    }
    const active = port;
    starting = true;
    choseWhileStarting = false;
    changes.clear();
    uncertain = false;
    startFailure = undefined;
    notice = undefined;
    changed();
    const original = selection.id;
    const before = records;
    const result = await active.create({ cols: 80, rows: 24 }, command);
    if (result.ok && command) selection.started?.(command, result.value.terminal);
    if (port !== active) return;
    starting = false;
    if (!result.ok) {
      if (!appeared(command, before, records)) {
        startFailure = { ...result.failure, command };
        announce("Could not start a terminal. " + plainText(result.failure.message));
      }
      pending = true;
    } else {
      const t = result.value.terminal;
      if (t.target.session !== session || uncertain || changes.get(t.id) === null) pending = true;
      else {
        if (!changes.has(t.id)) event(t);
        if (!original || selection.id === original) selection.id = t.id;
      }
    }
    changes.clear();
    if (pending) void refresh();
    else changed();
  }
  function report(failure: Failure) {
    notice = failure;
    if (failure.code === "terminal_exited" || failure.code === "not_found") void refresh();
    changed();
  }
  async function close(t: Terminal, confirmed = false) {
    const active = port;
    const exists = () => records.some((r) => sameTerminal(r, t));
    if (!active || !exists()) return;
    if (t.state === "running" && !confirmed && asksFirst("closeTerminal")) {
      confirmation = t;
      changed();
      return;
    }
    confirmation = undefined;
    notice = undefined;
    changed();
    const result = await active.close(t.id);
    if (active !== port || !exists()) return;
    if (!result.ok) report(result.failure);
    else event(t.id);
  }
  return {
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => revision,
    get state() {
      return {
        records,
        selected: selected(),
        port,
        listed,
        listing,
        starting,
        error,
        startFailure,
        choseWhileStarting,
        confirmation,
        notice,
        announcement,
      };
    },
    connect(
      active: TerminalPort,
      request?: "empty" | "always" | FolderCommand,
      source?: SessionSource,
    ) {
      selection.stopWatching?.();
      selection.report = report;
      const connection = source && connectionId(source.getConnection());
      port = active;
      records = [];
      listing = listed = starting = pending = false;
      changes.clear();
      notice = startFailure = confirmation = undefined;
      createAfterList = request;
      const stop = port.watch(event);
      void refresh();
      return () => {
        selection.report = undefined;
        port = undefined;
        if (inputs.size && source && connectionId(source.getConnection()) === connection) {
          const off = source.subscribeConnection(() => {
            if (connectionId(source.getConnection()) !== connection)
              for (const queue of inputs.values()) queue.stop();
          });
          selection.stopWatching = () => {
            stop();
            off();
            selection.stopWatching = undefined;
          };
        } else {
          stop();
          for (const queue of inputs.values()) queue.stop();
        }
        confirmation = undefined;
        createAfterList = undefined;
        changed();
      };
    },
    select(id: string) {
      selection.id = id;
      notice = startFailure = undefined;
      choseWhileStarting = starting;
      changed();
    },
    cancel(this: void) {
      confirmation = undefined;
      changed();
    },
    input,
    create,
    close,
    refresh,
    report,
  };
}
export type TerminalList = ReturnType<typeof terminalList>;
