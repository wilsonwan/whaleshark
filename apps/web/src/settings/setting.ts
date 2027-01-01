import { isFollowedSetting, type SettingsScope } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { plainText } from "../git/paths";
import {
  connectionId,
  ready,
  type ConnectionStatus,
  type MachineSettings,
  type SettingsChange,
  mayHaveArrived,
  type Failure,
  type Outcome,
} from "../sessions";
import { useScope, useTargets, type Own, type SettingsTarget } from "./scope";

export interface Setting<Value> {
  id: string;
  /** Settings of one group are not written at the same time. A setting is its own group by default. */
  group?: string;
  supports?: (connection: ConnectionStatus) => boolean;
  /** Undefined when the server does not have the setting, or has a value this app does not know. */
  read: (settings: MachineSettings) => Value | undefined;
  change: (value: Value) => SettingsChange;
  /** Names the values while they differ. Without it, the row does that itself. */
  show?: (value: Value) => string;
  /** Whether two values are equal. Identity by default. */
  same?: (a: Value, b: Value) => boolean;
}

/** Whether the server shares the setting with the person's other computers. */
const isShared = (settings: MachineSettings | null, id: string) =>
  settings?.onlyHere !== undefined && isFollowedSetting(id);
const isOnlyHere = (settings: MachineSettings | null, id: string) =>
  isShared(settings, id) && settings!.onlyHere!.includes(id);

interface Save {
  previous: unknown;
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

export const unconfirmed = (failure: Failure) =>
  failure.code === "timeout" || failure.code === "connection_lost" || mayHaveArrived(failure);

export async function put(
  target: SettingsTarget,
  setting: Pick<Setting<unknown>, "id" | "group" | "read">,
  change: () => Promise<Outcome<void>>,
): Promise<boolean> {
  const { saves } = editsOf(target);
  const key = saveKey(target, setting.id);
  if (target.source.getConnection() !== target.connection && saves.get(key)?.failure?.unconfirmed)
    return false;
  const started: Save = {
    previous: target.settings && setting.read(target.settings),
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
    const outcome = await change();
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
    ? `The server on ${name} is too old for this setting.`
    : "Connect to change this setting.";
}

/**
  A setting as the chosen connections have it. Writing sends the change once to each of them that is
  connected and has the setting. With `own`, it is only of that connection, and for a connection by
  its id a change of a shared setting also stays there.
  A shared setting changes for every computer while all are chosen, apart from those with a value of
  their own, and otherwise for the chosen one only.
*/
export function useSetting<Value>(setting: Setting<Value>, own: Own = false) {
  const targets = useTargets(own).filter(
    ({ connection }) => setting.supports?.(connection) !== false,
  );
  const { all: whole, several } = useScope();
  return useTargetSetting(setting, targets, whole && !own, several, own);
}

export function useTargetSetting<Value>(
  setting: Setting<Value>,
  targets: readonly SettingsTarget[],
  all = true,
  several = targets.length > 1,
  own: Own = false,
) {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  );
  const rows = targets.map((target) => ({
    target,
    value: target.settings ? setting.read(target.settings) : undefined,
    online: target.machine !== null && ready(target.connection),
    save: editsOf(target).saves.get(saveKey(target, setting.id)),
    apart: all && isOnlyHere(target.settings, setting.id),
  }));
  const writable = rows.filter((row) => row.online && row.value !== undefined && !row.apart);
  const apart = rows.filter((row) => row.apart && row.value !== undefined);
  const together = rows.filter((row) => row.value !== undefined && !row.apart);
  const known = together.length > 0 ? together : apart;
  const shown = writable.length > 0 ? writable : known;
  const value = shown[0]?.value;
  const { show, same = Object.is } = setting;
  const mixed = shown.some((row) => !same(row.value!, value!));
  const group = setting.group ?? setting.id;
  const groupSaving = () => rows.some(({ target }) => saving(target, group));
  const tooOld = rows.filter((row) => row.online && row.value === undefined);

  const lines: string[] = [];
  if (mixed && show && shown !== apart)
    lines.push(shown.map((row) => `${row.target.name}: ${show(row.value!)}`).join(" · "));
  if (show) for (const row of apart) lines.push(`Only on ${row.target.name}: ${show(row.value!)}`);
  if (known === apart && apart.length > 0)
    lines.push("Each computer has its own. Choose one of them to change it.");
  if (all && writable.length > 0 && tooOld.length > 0) {
    const names = listNames(tooOld.map((row) => row.target.name));
    lines.push(
      tooOld.length === 1
        ? `The server on ${names} is too old for this setting, so it is left out.`
        : `The servers on ${names} are too old for this setting, so they are left out.`,
    );
  }
  const outdated =
    known.length === 0 && tooOld[0]?.target.machine ? tooOld[0].target.machine : undefined;
  if (known.length === 0 && targets[0]) lines.push(unavailable(tooOld[0]?.target ?? targets[0]));

  const failures = rows.flatMap(({ target, save }) => {
    const failure = save?.failure;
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
    /** The computer whose server does not have the setting, when no other has it either. */
    outdated,
    awaitingConfirmation: rows.some(
      ({ target, value, online, save }) =>
        save?.failure?.unconfirmed &&
        (!online ||
          value === undefined ||
          (connectionId(save.connection) === connectionId(target.connection) &&
            Object.is(save.previous, value))),
    ),
    failure: failures.length > 0 ? failures.join("\n") : null,
    /** The connections with a value of their own, which a change for all of them leaves. */
    apart: apart.map((row) => row.target),
    onlyHere: rows.length === 1 && isOnlyHere(rows[0]!.target.settings, setting.id),
    /** Goes back to the value that the computers share. */
    async follow() {
      if (groupSaving()) return;
      await Promise.all(
        writable.map(({ target }) =>
          put(target, setting, () => target.source.followSharedSettings([setting.id])),
        ),
      );
    },
    /** The targets a change goes to. */
    targets: writable.map((row) => row.target),
    /** Per-target edits succeed when all accept them. Other writes report whether any did. */
    async write(next: Value, forTarget?: (target: SettingsTarget) => Value): Promise<boolean> {
      if (writable.length === 0 || groupSaving()) return false;
      const scope: SettingsScope =
        typeof own !== "string" && (all || !several) ? "everywhere" : "here";
      const taken = await Promise.all(
        writable.map(({ target }) =>
          put(target, setting, () =>
            target.source.updateSettings({
              ...setting.change(forTarget ? forTarget(target) : next),
              ...(own !== true && isShared(target.settings, setting.id) && { scope }),
            }),
          ),
        ),
      );
      return forTarget ? taken.every(Boolean) : taken.includes(true);
    },
    forget() {
      for (const { target, save } of rows)
        if (save?.failure) editsOf(target).saves.delete(saveKey(target, setting.id));
      publish();
    },
  };
}

export type SettingState<Value> = ReturnType<typeof useSetting<Value>>;

export function settingFailure<Value>(state: SettingState<Value>, computer?: string) {
  return computer && state.failure && !state.awaitingConfirmation
    ? computer + " · " + state.failure
    : state.failure;
}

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
  const key = JSON.stringify([setting.id, state.all, ...targets.map((target) => target.machine)]);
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
    edited: draft !== undefined,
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
      if (!current || current !== draft || current.rejected || state.saving) return;
      if (mixed && current.text === "" && !state.failure) return set(null);
      const parsed = parse(current.text);
      if ("error" in parsed) return set({ ...current, error: parsed.error });
      if (!mixed && parsed.value === value) return set(null);
      if (!keepRefused) set(null);
      const taken = await state.write(parsed.value);
      if (taken && drafts?.get(key) === current) set(null);
    },
  };
}
