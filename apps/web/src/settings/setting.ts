import { useSyncExternalStore } from "react";
import { plainText } from "../git/paths";
import {
  ready,
  type ConnectionStatus,
  type MachineSettings,
  type SettingsChange,
  appFailures,
  type Failure,
} from "../sessions";
import { useScope, useTargets, type SettingsTarget } from "./scope";

export interface Setting<Value> {
  id: string;
  /** Settings of one group are not written at the same time. A setting is its own group by default. */
  group?: string;
  /** Undefined when the server does not have the setting, or has a value this app does not know. */
  read: (settings: MachineSettings) => Value | undefined;
  change: (value: Value) => SettingsChange;
  /** Names the values while they differ. Without it, the row does that itself. */
  show?: (value: Value) => string;
  /** Whether two values are equal. Identity by default. */
  same?: (a: Value, b: Value) => boolean;
}

interface Save {
  connection: ConnectionStatus;
  group: string;
  saving: boolean;
  failure: { message: string; unconfirmed: boolean } | null;
}

interface Draft {
  text: string;
  error: string | null;
  /** The text typed last was not taken, so the text shown is not what the person meant. */
  rejected: boolean;
  connections: readonly ConnectionStatus[];
}

interface Edits {
  saves: Map<string, Save>;
  drafts: Map<string, Draft>;
}

const edits = new WeakMap<object, Edits>();
const listeners = new Set<() => void>();
let version = 0;

function editsOf({ source }: SettingsTarget): Edits {
  const owner = source.forMachine ?? source;
  let found = edits.get(owner);
  if (!found) {
    found = { saves: new Map(), drafts: new Map() };
    edits.set(owner, found);
  }
  return found;
}

function publish() {
  version++;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const saveKey = (target: SettingsTarget, setting: string) => `${target.machine}/${setting}`;

function saving(target: SettingsTarget, group: string, setting = ""): boolean {
  const start = saveKey(target, setting);
  return [...editsOf(target).saves].some(
    ([key, save]) =>
      save.saving &&
      save.group === group &&
      save.connection === target.connection &&
      (setting ? key === start : key.startsWith(start)),
  );
}

const unconfirmed = (failure: Failure) =>
  failure.code === "timeout" ||
  failure.code === "connection_lost" ||
  failure.message === appFailures.connection_lost;

async function put(
  target: SettingsTarget,
  setting: Pick<Setting<never>, "id" | "group">,
  change: SettingsChange,
): Promise<boolean> {
  const { saves } = editsOf(target);
  const key = saveKey(target, setting.id);
  const started: Save = {
    connection: target.connection,
    group: setting.group ?? setting.id,
    saving: true,
    failure: null,
  };
  const finish = (failure: Save["failure"]) => {
    if (saves.get(key) !== started) return;
    if (failure) saves.set(key, { ...started, saving: false, failure });
    else saves.delete(key);
    publish();
  };
  saves.set(key, started);
  publish();
  if (target.source.getConnection() !== target.connection) {
    finish({ message: "It connected again before the change was sent.", unconfirmed: false });
    return false;
  }
  try {
    const outcome = await target.source.updateSettings(change);
    finish(
      outcome.ok
        ? null
        : {
            message: plainText(outcome.failure.message),
            unconfirmed: unconfirmed(outcome.failure),
          },
    );
    return outcome.ok;
  } catch {
    finish({ message: "", unconfirmed: true });
    return false;
  }
}

export function listNames(names: readonly string[]): string {
  return names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function unavailable(target: SettingsTarget): string {
  const { machine, name, connection } = target;
  if (machine === null) return "Choose a connection to change this setting.";
  return ready(connection) || (connection.source === "server" && connection.tooOld)
    ? `Update the server on ${name} to change this setting.`
    : "Connect to change this setting.";
}

/**
  A setting as the chosen connections have it. Writing sends the change once to each of them that is
  connected and has the setting. With `own`, it is only of the connection the page's source is for.
*/
export function useSetting<Value>(setting: Setting<Value>, own = false) {
  const targets = useTargets(own);
  const { all: whole } = useScope();
  const all = whole && !own;
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  );
  const rows = targets.map((target) => ({
    target,
    value: target.settings ? setting.read(target.settings) : undefined,
    online: target.machine !== null && ready(target.connection),
    failure: editsOf(target).saves.get(saveKey(target, setting.id))?.failure ?? null,
  }));
  const writable = rows.filter((row) => row.online && row.value !== undefined);
  const known = rows.filter((row) => row.value !== undefined);
  const shown = writable.length > 0 ? writable : known;
  const value = shown[0]?.value;
  const { show, same = Object.is } = setting;
  const mixed = shown.some((row) => !same(row.value!, value!));
  const group = setting.group ?? setting.id;
  const groupSaving = () => writable.some(({ target }) => saving(target, group));
  const tooOld = rows.filter((row) => row.online && row.value === undefined);

  const lines: string[] = [];
  if (mixed && show)
    lines.push(shown.map((row) => `${row.target.name}: ${show(row.value!)}`).join(" · "));
  const away = rows.filter((row) => !row.online);
  if (all && writable.length > 0 && away.length > 0)
    lines.push(
      `${listNames(away.map((row) => row.target.name))} ${
        away.length === 1
          ? "is not connected, so it keeps its setting."
          : "are not connected, so they keep their settings."
      }`,
    );
  if (all && writable.length > 0 && tooOld.length > 0) {
    const names = listNames(tooOld.map((row) => row.target.name));
    lines.push(
      tooOld.length === 1
        ? `The server on ${names} is too old for this setting, so it is left out.`
        : `The servers on ${names} are too old for this setting, so they are left out.`,
    );
  }
  if (known.length === 0 && targets[0]) lines.push(unavailable(tooOld[0]?.target ?? targets[0]));

  const failures = rows.flatMap(({ target, failure }) => {
    if (!failure) return [];
    if (failure.unconfirmed)
      return `Could not confirm the change. Check the setting on ${target.name} before trying again.`;
    return all ? `${target.name} did not change: ${failure.message}` : failure.message;
  });

  return {
    all,
    value: mixed ? undefined : value,
    known: known.length > 0,
    mixed,
    disabled: writable.length === 0 || groupSaving(),
    saving: writable.some(({ target }) => saving(target, group, setting.id)),
    lines,
    failure: failures.length > 0 ? failures.join("\n") : null,
    /** The targets a change goes to. */
    targets: writable.map((row) => row.target),
    /** Resolves once every server has answered, with whether one or more took the change. */
    async write(next: Value): Promise<boolean> {
      if (writable.length === 0 || groupSaving()) return false;
      const change = setting.change(next);
      const taken = await Promise.all(writable.map(({ target }) => put(target, setting, change)));
      return taken.includes(true);
    },
    forget() {
      for (const { target, failure } of rows)
        if (failure) editsOf(target).saves.delete(saveKey(target, setting.id));
      publish();
    },
  };
}

export type SettingState<Value> = ReturnType<typeof useSetting<Value>>;

export type Parsed<Value> = { value: Value } | { error: string };

/**
  The text of a setting that is typed. It is written on `commit`, and dropped when the choice or a
  connection changes. `keepRefused` keeps the text after a refusal, for correction.
*/
export function useDraft<Value extends string | number>(
  setting: Setting<Value>,
  state: SettingState<Value>,
  { parse, keepRefused = false }: { parse: (text: string) => Parsed<Value>; keepRefused?: boolean },
) {
  const { targets, mixed, value } = state;
  const connections = targets.map((target) => target.connection);
  const first = targets[0];
  const drafts = first && editsOf(first).drafts;
  const key = targets.map((target) => target.machine).join(" ") + "/" + setting.id;
  const found = drafts?.get(key);
  const draft =
    found?.connections.length === connections.length &&
    found.connections.every((connection, i) => connection === connections[i])
      ? found
      : undefined;
  const saved = value === undefined ? "" : String(value);
  const set = (next: Omit<Draft, "connections"> | null) => {
    if (next) drafts?.set(key, { ...next, connections });
    else drafts?.delete(key);
    publish();
  };
  return {
    text: draft?.text ?? saved,
    error: draft?.error ?? null,
    type(text: string) {
      state.forget();
      set({ text, error: null, rejected: false });
    },
    /** Keeps the text shown, and says what is wrong with the one typed. */
    reject(error: string) {
      set({ text: draft?.text ?? saved, error, rejected: true });
    },
    async commit() {
      const current = drafts?.get(key);
      if (!current || current !== draft) return;
      if (mixed && current.text === "" && !current.rejected) return set(null);
      const parsed = parse(current.text);
      if (current.rejected) return;
      if ("error" in parsed) return set({ ...current, error: parsed.error });
      if (!mixed && parsed.value === value) return set(null);
      if (!keepRefused) set(null);
      const taken = await state.write(parsed.value);
      if (taken && drafts?.get(key) === current) set(null);
    },
  };
}
