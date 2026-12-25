import { errorCode, messageKeysFeature } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import {
  agentRunning,
  appFailures,
  hasFeature,
  mayHaveArrived,
  newKey,
  ready,
  type ConnectionStatus,
  type Failure,
  type Outcome,
  type Session,
  type SessionSource,
} from "../sessions";
import type { Place } from "./draft-store";
import { backAgain, draftFor, hiddenKeyText, machineOf, newSessionKey, uploaded } from "./drafts";
import { joinExcerpts } from "./excerpts";
import {
  fullText,
  readUnsent,
  unsentPlaces,
  watchUnsent,
  writeUnsent,
  type UnsentMessage,
} from "./unsent-store";

export { fullText };
export const archivedText = "This session was archived, so the message was not sent.";
export const removedText = "The session of this message is gone, so the message was not sent.";

/** How long the message stays in view for its item to arrive after the server took it. */
const arrivalMs = 3000;
const retryMs = 2000;
/** How far the clocks of two computers may be apart. */
const clockGap = 5000;

export type Shown = UnsentMessage | (Omit<UnsentMessage, "state"> & { state: "sent" });
/** Whether no server is being asked to take it. */
export const canChange = ({ state }: Shown) => state === "waiting" || state === "unsure";
type Settled = (outcome: Outcome<void>) => void;

interface Written {
  id: string;
  text: string;
  at: number;
}

/** Whether the server has the message as `written`. A server without keys gives it an id itself. */
export function arrivedAs(message: Shown, written: Written) {
  if (written.id === message.key) return true;
  return written.text === fullText(message) && written.at >= message.at - clockGap;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One window at a time, where the browser can tell them apart. */
function alone(place: Place, work: () => Promise<void>): Promise<void> {
  const { locks } = navigator as { locks?: LockManager };
  if (!locks) return work();
  const name = "whaleshark.unsent." + JSON.stringify([place.machine, place.session]);
  return locks.request(name, work) as Promise<void>;
}

/** The messages of one session that the server is not known to have, oldest first. */
class Unsent {
  readonly place: Place;
  #messages: readonly UnsentMessage[];
  #sent: readonly Shown[] = [];
  #shown: readonly Shown[];
  #raw: string | null;
  #listeners = new Set<() => void>();
  #settled = new Map<string, Settled>();
  #sending = false;
  #editing = new Set<string>();
  /** The keys of what could not go out as soon as it was written. */
  #waited: Set<string>;

  constructor(place: Place) {
    this.place = place;
    const { raw, messages } = readUnsent(place);
    this.#raw = raw;
    this.#messages = messages;
    this.#shown = messages;
    this.#waited = new Set(messages.map(({ key }) => key));
  }

  read = () => this.#shown;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  #notify() {
    this.#shown = [...this.#sent, ...this.#messages];
    for (const listener of this.#listeners) listener();
  }

  /** Takes over what another window changed. This window keeps the keys in what it wrote. */
  follow() {
    const { raw, messages } = readUnsent(this.place);
    if (raw === this.#raw) return;
    this.#raw = raw;
    const own = new Map(this.#messages.map((message) => [message.key, message]));
    this.#messages = messages.map((message) => {
      const mine = own.get(message.key);
      return mine && message.hidden && !mine.hidden ? { ...mine, state: message.state } : message;
    });
    this.#notify();
  }

  #change(change: (messages: readonly UnsentMessage[]) => readonly UnsentMessage[]) {
    this.follow();
    this.#messages = change(this.#messages);
    this.#raw = writeUnsent(this.place, this.#messages);
    this.#notify();
  }

  #update(key: string, change: Partial<UnsentMessage>) {
    this.#change((all) => all.map((row) => (row.key === key ? { ...row, ...change } : row)));
  }

  /** `settled` hears once whether the server took it. */
  add(message: UnsentMessage, settled?: Settled) {
    if (settled) this.#settled.set(message.key, settled);
    if (this.#messages.length) this.#waited.add(message.key);
    this.#change((all) => [...all, message]);
  }

  /** Puts a removed message back before the first of `after` that still waits. */
  putBack(message: UnsentMessage, after: readonly string[]) {
    this.#change((all) => {
      const next = after.map((key) => all.findIndex((row) => row.key === key));
      const at = next.find((index) => index >= 0) ?? all.length;
      return all.toSpliced(at, 0, message);
    });
  }

  remove(key: string) {
    this.#change((all) => all.filter((row) => row.key !== key));
  }

  /** While a message is changed, neither it nor what was written after it goes out. */
  edit(key: string, editing: boolean) {
    if (editing) this.#editing.add(key);
    else this.#editing.delete(key);
  }

  /**
   * What was changed is another message, so it gets another key. Returns false when the message
   * no longer waits, as another window can send or remove it meanwhile.
   */
  replace(key: string, text: string, files: readonly string[]): boolean {
    let replaced = false;
    this.#change((all) =>
      all.map((row) => {
        if (row.key !== key || !canChange(row)) return row;
        replaced = true;
        return {
          ...row,
          key: newKey(),
          text,
          files: row.files.filter(({ id }) => files.includes(id)),
          state: "waiting",
          hidden: undefined,
        };
      }),
    );
    return replaced;
  }

  /** Sends a message again that did not show up on the server. */
  again(key: string) {
    this.#update(key, { state: "waiting", at: Date.now() });
  }

  #settle(message: UnsentMessage, outcome: Outcome<void>) {
    this.#waited.delete(message.key);
    const settled = this.#settled.get(message.key);
    this.#settled.delete(message.key);
    if (outcome.ok && message.delivery !== "steer") {
      const sent = { ...message, state: "sent" as const };
      this.#sent = [...this.#sent, sent];
      setTimeout(() => {
        this.#sent = this.#sent.filter((row) => row !== sent);
        this.#notify();
      }, arrivalMs);
    }
    this.remove(message.key);
    if (settled) settled(outcome);
    else if (!outcome.ok) giveBack(this.place, message, outcome.failure);
  }

  #refuse(message: UnsentMessage, text: string, place = this.place) {
    this.#settled.delete(message.key);
    this.remove(message.key);
    giveBack(place, message, { message: text });
  }

  /** Sends what waits, one after the other, for as long as the server is there. */
  async send(source: SessionSource) {
    if (this.#sending || !this.#messages.length) return;
    this.#sending = true;
    try {
      await alone(this.place, async () => {
        this.follow();
        while (await this.#sendNext(source));
      });
    } finally {
      this.#sending = false;
    }
  }

  async #sendNext(source: SessionSource): Promise<boolean> {
    const state = ready(source.getConnection()) ? source.getState() : null;
    if (!state) {
      for (const { key } of this.#messages) this.#waited.add(key);
      return false;
    }
    const message = this.#messages.find(({ state }) => state !== "unsure");
    if (!message || this.#editing.has(message.key)) return false;
    const session = state.sessions.find(({ id }) => id === this.place.session);
    if (message.state === "tried" && (message.hidden || !session || !takesKeys(source)))
      return this.#lookFor(message, source, !!session);
    if (message.hidden) {
      this.#refuse(message, hiddenKeyText);
      return true;
    }
    if (!session || (session.archivedAt !== null && !message.archived)) {
      const kept =
        !!session ||
        message.project === undefined ||
        state.projects.some(({ id }) => id === message.project);
      if (kept) this.#refuse(message, archivedText);
      else this.#refuse(message, removedText, { ...this.place, session: newSessionKey });
      return true;
    }
    return this.#hand(message, session, source);
  }

  async #hand(message: UnsentMessage, session: Session, source: SessionSource) {
    const { key } = message;
    this.#update(key, { state: "tried" });
    const late = this.#waited.has(key) || Date.now() - message.at > retryMs;
    const { outcome, delivery } = await handOver(message, session, source, late);
    if (outcome.ok || !mayHaveArrived(outcome.failure)) {
      const away = !outcome.ok && outcome.failure.message === appFailures.not_connected;
      if (away) this.#update(key, { state: message.state });
      else this.#settle({ ...message, delivery }, outcome);
      return !away;
    }
    if (outcome.failure.message !== appFailures.connection_lost) await pause(retryMs);
    return true;
  }

  /** Looks for a message on a server that would add it a second time. */
  async #lookFor(message: UnsentMessage, source: SessionSource, listed: boolean) {
    let found: boolean;
    try {
      found = await hasArrived(message, this.place.session, source);
    } catch {
      await pause(retryMs);
      return true;
    }
    if (found) this.#settle(message, { ok: true, value: undefined });
    else if (message.hidden) this.#refuse(message, hiddenKeyText);
    else this.#update(message.key, { state: listed ? "unsure" : "waiting" });
    return true;
  }
}

function takesKeys(source: SessionSource) {
  const connection = source.getConnection();
  return connection.source === "server" && hasFeature(connection, messageKeysFeature);
}

function deliveryNow(chosen: UnsentMessage["delivery"], running: boolean) {
  if (running) return chosen === "start" ? "queue" : chosen;
  return chosen === "steer" ? "start" : chosen;
}

async function handOver(
  message: UnsentMessage,
  session: Session,
  source: SessionSource,
  late: boolean,
) {
  const text = fullText(message);
  const files = message.files.map(({ id }) => id);
  const key = takesKeys(source) ? message.key : undefined;
  const send = (delivery: UnsentMessage["delivery"]) => {
    const again = files.some((id) => message.again?.includes(id)) || undefined;
    const replaces = message.replaces?.item;
    if (replaces !== undefined)
      return source.send(session.id, text, delivery, files, again, key, replaces);
    if (key || again) return source.send(session.id, text, delivery, files, again, key);
    if (files.length) return source.send(session.id, text, delivery, files);
    return source.send(session.id, text, delivery);
  };
  const chosen = message.delivery;
  const adapts = late && !message.replaces;
  const others = adapts ? [deliveryNow(chosen, true), "queue" as const] : [];
  let delivery = adapts ? deliveryNow(chosen, agentRunning(session)) : chosen;
  let outcome = await send(delivery);
  for (const other of others) {
    if (outcome.ok || !canGoOtherwise(outcome.failure)) break;
    if (other === delivery) continue;
    delivery = other;
    outcome = await send(delivery);
  }
  return { delivery, outcome };
}

const canGoOtherwise = ({ code }: Failure) =>
  code === errorCode.sessionBusy || code === errorCode.unsupported;

async function hasArrived(message: UnsentMessage, session: string, source: SessionSource) {
  const queue = await source.queue(session);
  if (!queue.ok) {
    if (queue.failure.code === errorCode.notFound) return false;
    throw new Error(queue.failure.message);
  }
  if (queue.value.some((entry) => arrivedAs(message, entry))) return true;
  const { items } = await source.fetchTimeline(session);
  return items.some(
    (item) => item.kind === "user" && arrivedAs(message, { ...item, at: item.time }),
  );
}

/** Puts a message into the box of the place, before what is there, and says why. */
function giveBack({ machine, session }: Place, message: UnsentMessage, failure: Failure) {
  const draft = draftFor(session, machine);
  const current = draft.read();
  draft.update({
    text: [message.text, current.text].filter(Boolean).join("\n"),
    excerpts: joinExcerpts(message.excerpts, current.excerpts),
    chips: [...backAgain(uploaded(message.files, failure), message.again), ...current.chips],
    ...(session !== newSessionKey &&
      message.replaces &&
      !current.replaces && { replaces: message.replaces }),
    failure: failure.message,
  });
}

const machines = new Map<string, Map<string, Unsent>>();

export function unsentFor(session: string, machine: string): Unsent {
  let sessions = machines.get(machine);
  if (!sessions) machines.set(machine, (sessions = new Map<string, Unsent>()));
  let unsent = sessions.get(session);
  if (!unsent) sessions.set(session, (unsent = new Unsent({ machine, session })));
  return unsent;
}

export function useUnsent(session: string, machine: string) {
  const unsent = unsentFor(session, machine);
  return { unsent, messages: useSyncExternalStore(unsent.subscribe, unsent.read) };
}

/** Keeps a message that was tried once, and asks the server again. */
export function keepTried(
  { machine, session }: Place,
  message: Omit<UnsentMessage, "state" | "excerpts" | "delivery">,
  source: SessionSource,
) {
  const unsent = unsentFor(session, machine);
  unsent.add({ ...message, excerpts: [], delivery: "start", state: "tried" });
  void unsent.send(source.forMachine?.(machine) ?? source);
}

/** Sends what waits for each computer as soon as it can be reached. */
export function sendUnsent(source: SessionSource) {
  const connections = new Map<string, number>();
  const connectionOf = (status: ConnectionStatus) =>
    status.source === "server" && status.state.state === "connected" ? status.state.connection : 0;
  const send = () => {
    const rows = source.forMachine
      ? (source.getState()?.machines ?? []).map(({ id }) => [id, source.forMachine!(id)] as const)
      : [[machineOf(source.getConnection()), source] as const];
    const back = new Map<string, SessionSource>();
    for (const [machine, own] of rows) {
      const connection = own?.getConnection();
      if (!own || !connection || !ready(connection) || !own.getState()) connections.delete(machine);
      else {
        const current = connectionOf(connection);
        if (connections.get(machine) === current) continue;
        connections.set(machine, current);
        back.set(machine, own);
      }
    }
    if (!back.size) return;
    for (const { machine, session } of unsentPlaces())
      if (back.has(machine)) unsentFor(session, machine);
    for (const [machine, own] of back)
      for (const unsent of machines.get(machine)?.values() ?? []) void unsent.send(own);
  };
  send();
  const stops = [
    source.subscribe(send),
    source.subscribeConnection(send),
    watchUnsent(({ machine, session }) => machines.get(machine)?.get(session)?.follow()),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}

export function resetUnsent() {
  machines.clear();
}
