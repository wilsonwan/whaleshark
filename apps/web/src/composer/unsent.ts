import {
  errorCode,
  archiveAfterMergeFeature,
  guardedEditsFeature,
  newerMessagesText,
  messageKeysFeature,
  quotePlacesFeature,
  sideChatKeysFeature,
} from "@whaleshark/protocol";
import { followUpDelivery } from "../delivery";
import { knownAgent } from "../new-session";
import { ownKept } from "../saved-settings";
import { useSyncExternalStore } from "react";
import {
  agentRunning,
  appFailures,
  folderRecovery,
  folderBlocked,
  canRecover,
  hasFeature,
  ok,
  failed,
  mayHaveArrived,
  newKey,
  ready,
  type ConnectionStatus,
  type Failure,
  type Outcome,
  type Session,
  type SessionSource,
} from "../sessions";
import { savedPlaces, type Place } from "./draft-store";
import {
  archivedText,
  backAgain,
  type Draft,
  draftFor,
  draftSessions,
  readyFiles,
  sideChatParent,
  sideChatPrefix,
  unsentReporters,
  hiddenKeyText,
  machineOf,
  newSessionKey,
  uploaded,
} from "./drafts";
import { joinExcerpts, pickedCommand, quoteLinks, withNotes } from "./excerpts";
import { tooLong } from "./length";
import {
  fullText,
  readUnsent,
  unsentPlaces,
  watchUnsent,
  writeUnsent,
  type UnsentMessage,
} from "./unsent-store";

export { fullText };
export const messageReturnListeners = new Set<(session: string) => void>();

export const removedText = "The session of this message is gone, so the message was not sent.";

/** How long the message stays in view for its item to arrive after the server took it. */
const arrivalMs = 3000;
const retryMs = 2000;
/** How far the clocks of two computers may be apart. */
const clockGap = 5000;

export type Shown = UnsentMessage | (Omit<UnsentMessage, "state"> & { state: "sent" });

export const placementKey = (message: Shown) => message.originalKey ?? message.key;

export interface Removed {
  message: UnsentMessage;
  before: readonly string[];
  after: readonly string[];
}

export function restoreIndex(rows: readonly Shown[], { before, after }: Removed) {
  for (const key of after) {
    const index = rows.findIndex((row) => placementKey(row) === key);
    if (index >= 0) return index;
  }
  return rows.findLastIndex((row) => before.includes(placementKey(row))) + 1;
}

/** Whether no server is being asked to take it. */
export const canChange = ({ state }: Shown) => state === "waiting" || state === "unsure";

/** `behind` is a message that stood only behind one on its way, `held` one that could not go. */
type Wait = "behind" | "held";
type Settled = (outcome: Outcome<void> | null, message: UnsentMessage) => void;

interface Written {
  id: string;
  text: string;
  at: number;
  seq?: number;
  from?: { session: string };
  automatic?: string;
  news?: unknown;
  attachments?: readonly { id: string }[];
}

/** Whether the server has the message as `written`. A server without keys gives it an id itself. */
export function arrivedAs(message: Shown, written: Written) {
  if (written.id === message.key) return true;
  if (written.from || written.automatic !== undefined || written.news) return false;
  const { attempt, files } = message;
  if (attempt === "keyed" || canChange(message)) return false;
  if (!attempt && message.state !== "sent") return false;
  if (
    attempt &&
    ((attempt.displayOnly && written.seq === undefined) ||
      attempt.queue.includes(written.id) ||
      (written.seq !== undefined && written.seq <= attempt.seq))
  )
    return false;
  return (
    written.text === fullText(message) &&
    written.at >= message.at - clockGap &&
    files.length === (written.attachments?.length ?? 0) &&
    files.every(({ id }, index) => id === written.attachments?.[index]?.id)
  );
}

function isOriginal(draft: Draft, sent: UnsentMessage) {
  const { text, command, excerpts, chips, replaces } = draft.read();
  const files = readyFiles(chips);
  const links = quoteLinks(excerpts, command);
  const original = quoteLinks(sent.excerpts, sent.command);
  return (
    fullText({ text, command, excerpts, files }) === fullText(sent) &&
    replaces?.item === sent.replaces?.item &&
    links.length === original.length &&
    links.every(({ item, seq, start, end }, i) => {
      const link = original[i];
      return link?.item === item && link.seq === seq && link.start === start && link.end === end;
    }) &&
    chips.length === sent.files.length &&
    files.length === sent.files.length &&
    files.every((file, i) => file.id === sent.files[i]?.id)
  );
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
  #settled = new Map<string, { settled: Settled; accepted?: () => void }>();
  #taking?: string;
  #reported = false;
  #sending = false;
  #beforeSend?: (session: Session) => UnsentMessage["attempt"];
  removals: readonly Removed[] = [];
  #editing = new Set<string>();
  #returning = new Set<string>();
  /** The keys of what could not go out as soon as it was written. */
  #waited: Map<string, Wait>;

  constructor(place: Place) {
    this.place = place;
    const { raw, messages } = readUnsent(place);
    this.#raw = raw;
    this.#messages = messages;
    this.#reported = this.waiting;
    this.#shown = messages;
    this.#waited = new Map(messages.map(({ key }) => [key, "held"]));
  }

  get waiting() {
    return this.#messages.length > 0;
  }

  read = () => this.#shown;

  observe(beforeSend: (session: Session) => UnsentMessage["attempt"]) {
    this.#beforeSend = beforeSend;
    return () => {
      if (this.#beforeSend === beforeSend) this.#beforeSend = undefined;
    };
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  #notify(shown: readonly Shown[] = [...this.#sent, ...this.#messages]) {
    if (this.#taking && !this.#messages.some(({ key }) => key === this.#taking))
      this.#release(this.#taking);
    const waiting = this.waiting;
    this.#shown = shown;
    if (waiting !== this.#reported) {
      this.#reported = waiting;
      for (const report of unsentReporters) report(this.place.machine);
    }
    for (const listener of this.#listeners) listener();
  }

  #movePending(key: string, next: string) {
    const pending = this.#settled.get(key);
    if (pending) {
      this.#settled.delete(key);
      this.#settled.set(next, pending);
    }
    const wait = this.#waited.get(key);
    if (wait) this.#waited.set(next, wait);
    this.#waited.delete(key);
  }

  #hold() {
    for (const { key } of this.#messages) this.#waited.set(key, "held");
  }

  #onItsWay({ key, state }: UnsentMessage) {
    return state !== "unsure" && !this.#editing.has(key) && this.#waited.get(key) !== "held";
  }

  /** Takes over what another window changed. This window keeps the keys in what it wrote. */
  follow() {
    const { raw, messages } = readUnsent(this.place);
    if (raw === this.#raw) return;
    this.#raw = raw;
    const own = new Map(this.#messages.map((message) => [placementKey(message), message]));
    this.#messages = messages.map((message) => {
      const key = placementKey(message);
      const mine = own.get(key);
      if (!mine) return message;
      own.delete(key);
      if (mine.key !== message.key) {
        this.#movePending(mine.key, message.key);
        return message;
      }
      return message.hidden && !mine.hidden ? { ...mine, state: message.state } : message;
    });
    for (const message of own.values()) {
      this.#settled.get(message.key)?.settled(null, message);
      this.#settled.delete(message.key);
      this.#waited.delete(message.key);
    }
    this.#notify();
  }

  #change(
    change: (messages: readonly UnsentMessage[]) => readonly UnsentMessage[],
    requireSave = false,
  ) {
    this.follow();
    const messages = change(this.#messages);
    const result = writeUnsent(this.place, messages);
    if (requireSave && !result.saved) return false;
    this.#messages = messages;
    this.#raw = result.raw;
    this.#notify();
    return result.saved;
  }

  #update(key: string, change: Partial<UnsentMessage>) {
    return this.#change((all) => all.map((row) => (row.key === key ? { ...row, ...change } : row)));
  }

  /** `settled` hears the final outcome, or null on removal. Only a successful first attempt calls `accepted`. */
  add(message: UnsentMessage, settled?: Settled, accepted?: () => void, taking = false) {
    this.follow();
    const messages = [...this.#messages, message];
    const result = writeUnsent(this.place, messages);
    if (!result.saved && message.state === "waiting") return false;
    if (taking) this.#taking = message.key;
    if (settled) this.#settled.set(message.key, { settled, accepted });
    const tried = message.state === "tried";
    if (tried || this.removals.length || !this.#messages.every((row) => this.#onItsWay(row)))
      this.#waited.set(message.key, "held");
    else if (this.#messages.length) this.#waited.set(message.key, "behind");
    this.#messages = messages;
    this.#raw = result.raw;
    this.#notify();
    return result.saved;
  }

  putBack(removal: Removed) {
    return this.#change(
      (all) => all.toSpliced(restoreIndex(all, removal), 0, removal.message),
      true,
    );
  }

  remove(key: string, requireSave = true) {
    const message = this.#messages.find((row) => row.key === key);
    const saved = this.#change((all) => all.filter((row) => row.key !== key), requireSave);
    if (saved && message) this.#settled.get(key)?.settled(null, message);
    return saved;
  }

  /** While a message is changed, neither it nor what was written after it goes out. */
  edit(key: string, editing: boolean) {
    if (editing) this.#editing.add(key);
    else this.#editing.delete(key);
  }

  replace(key: string, text: string, files: UnsentMessage["files"]) {
    this.follow();
    const row = this.#messages.find((message) => message.key === key);
    if (!row || !canChange(row)) return;
    const hold = (problem?: string) => {
      if (this.#update(key, { state: "unsure" }))
        return problem ?? "Your change could not be saved. Try again.";
      return (
        (problem ?? "Your change could not be saved.") +
        " The original may still be sent if you close the app. Try again."
      );
    };
    const command = pickedCommand(text, row.command);
    const problem = tooLong(text, withNotes(row.excerpts, files), command);
    if (problem) return hold(problem);
    const replacement: UnsentMessage = {
      ...row,
      command,
      originalKey: placementKey(row),
      key: newKey(),
      text,
      files,
      state: "waiting",
      hidden: undefined,
      attempt: undefined,
    };
    const messages = this.#messages.map((message) => (message === row ? replacement : message));
    const result = writeUnsent(this.place, messages);
    if (!result.saved) return hold();
    this.#movePending(key, replacement.key);
    this.#messages = messages;
    this.#raw = result.raw;
    this.#notify();
    return null;
  }

  /** Sends a message again that did not show up on the server. */
  again(key: string) {
    this.#update(key, { state: "waiting", at: Date.now(), attempt: undefined });
  }

  retire(arrived: (message: Shown) => boolean) {
    const remaining = this.#shown.filter((message) => {
      const sendingQueued = message.state === "tried" && message.delivery === "queue";
      return !(message.state === "sent" || sendingQueued) || !arrived(message);
    });
    if (remaining.length === this.#shown.length) return;
    this.#sent = remaining.filter((message) => message.state === "sent");
    this.#notify(remaining);
  }

  #settle(message: UnsentMessage, outcome: Outcome<void>) {
    this.#waited.delete(message.key);
    const settled = this.#settled.get(message.key)?.settled;
    this.#settled.delete(message.key);
    if (outcome.ok && message.delivery !== "steer") {
      const sent = { ...message, state: "sent" as const };
      this.#sent = [...this.#sent, sent];
      setTimeout(() => this.retire((row) => row === sent), arrivalMs);
    }
    if (outcome.ok) this.remove(message.key, false);
    if (settled) settled(outcome, message);
    else if (!outcome.ok) giveBack(this.place, message, outcome.failure);
    if (!outcome.ok) this.#finishReturn(message, this.place);
  }

  #refuse(messages: UnsentMessage[], gone: boolean) {
    const place = gone ? { ...this.place, session: newSessionKey } : this.place;
    const reason = gone ? removedText : archivedText;
    const warning = messages.some((row) => row.hidden) ? hiddenKeyText : reason;
    for (const message of messages.reverse()) {
      this.#settled.delete(message.key);
      giveBack(place, message, { message: warning });
      this.#finishReturn(message, place);
    }
  }

  #finishReturn(message: UnsentMessage, place: Place) {
    const draft = draftFor(place.session, place.machine);
    if (place.session !== newSessionKey)
      for (const returned of messageReturnListeners) returned(place.session);
    if (!draft.savingFailed) return this.remove(message.key, false);
    this.#returning.add(message.key);
    this.#update(message.key, {
      state: "unsure",
      returnToNew: place.session === newSessionKey ? true : undefined,
    });
    const stop = draft.subscribe(() => {
      if (draft.savingFailed) return;
      stop();
      this.#returning.delete(message.key);
      this.#change((all) => all.filter((row) => row.key !== message.key || row.state !== "unsure"));
    });
  }

  /** Sends what waits, one after the other, for as long as the server is there. */
  async send(source: SessionSource) {
    if (this.#sending || !this.#messages.length) return;
    this.#sending = true;
    try {
      await alone(this.place, async () => {
        this.follow();
        const returning = this.#messages.filter(
          (row) => row.returnToNew && !this.#returning.has(row.key),
        );
        if (returning.length) this.#refuse(returning, true);
        while (await this.#sendNext(source));
      });
    } finally {
      this.#sending = false;
    }
  }

  #held(message: UnsentMessage) {
    return (
      this.#editing.has(message.key) ||
      this.removals.some(
        (removal) =>
          removal.message.state !== "unsure" && !removal.before.includes(placementKey(message)),
      )
    );
  }

  async #sendNext(source: SessionSource): Promise<boolean> {
    const state = ready(source.getConnection()) ? source.getState() : null;
    if (!state) {
      this.#hold();
      for (const pending of this.#settled.values()) pending.accepted = undefined;
      return false;
    }
    const message = this.#messages.find(
      ({ state, key }) => state !== "unsure" || this.#editing.has(key),
    );
    if (!message || this.#held(message)) {
      this.#hold();
      return false;
    }
    const session = state.sessions.find(({ id }) => id === this.place.session);
    if (session && folderBlocked(folderRecovery(source, session).read())) return false;
    const switched = (row: UnsentMessage) =>
      session && row.agent !== undefined && row.agent !== session.agent;
    if (
      message.state === "tried" &&
      (switched(message) ||
        message.hidden ||
        !session ||
        message.attempt !== "keyed" ||
        !takesKeys(source))
    )
      return this.#lookFor(message, source, !!session);
    let gone = false;
    if (!session) {
      gone =
        message.project !== undefined && !state.projects.some(({ id }) => id === message.project);
      if (!gone) {
        const connection = source.getConnection();
        const queue = await source.queue(this.place.session);
        if (connection !== source.getConnection() || !this.#messages.includes(message)) return true;
        if (!queue.ok && queue.failure.code !== errorCode.notFound) {
          await pause(retryMs);
          return true;
        }
        gone = !queue.ok;
      }
    }
    const refused = (row: UnsentMessage) =>
      row.hidden || (session?.archivedAt !== null && !row.archived);
    const returnsToDraft = (row: UnsentMessage) => !session || refused(row) || switched(row);
    if (
      returnsToDraft(message) &&
      this.removals.some(({ message: row }) => row.state === "waiting" && returnsToDraft(row))
    )
      return false;
    if (!session || refused(message)) {
      const returning = [message];
      for (const row of this.#messages.slice(this.#messages.indexOf(message) + 1)) {
        if (row.state !== "waiting" || (session && !refused(row))) break;
        if (this.#held(row)) return false;
        returning.push(row);
      }
      this.#refuse(returning, gone);
      return true;
    }
    if (switched(message)) {
      const returning: UnsentMessage[] = [];
      for (const row of this.#messages) {
        if (this.#editing.has(row.key)) break;
        if (row.state !== "waiting" || row.hidden || !switched(row)) continue;
        if (this.#held(row)) return false;
        returning.push(row);
      }
      for (const row of returning.reverse())
        this.#settle(row, failed("The agent changed. Check the message before sending."));
      return true;
    }
    return this.#hand(message, session, source);
  }

  async #hand(message: UnsentMessage, session: Session, source: SessionSource) {
    const { key } = message;
    const pending = this.#settled.get(key);
    const accepted = pending?.accepted;
    if (pending) pending.accepted = undefined;
    const attempt = takesKeys(source) ? "keyed" : this.#beforeSend?.(session);
    const saved = this.#update(key, { state: "tried", attempt });
    if (!saved && (message.state === "waiting" || attempt !== "keyed")) {
      this.#update(key, { state: "waiting", attempt: undefined });
      this.#release(key);
      draftFor(this.place.session, this.place.machine).update({
        failure: "The message could not be saved for sending. Free some space and try again.",
      });
      return false;
    }
    const tried = { ...message, attempt };
    const old = Date.now() - message.at > retryMs;
    const late = old || this.#waited.has(key);
    const starts = !old && this.#waited.get(key) !== "held" && message.delivery === "start";
    const result = await handOver(tried, session, source, late, starts);
    if (!result) {
      this.#hold();
      this.#update(key, { state: message.state, attempt: message.attempt });
      if (ready(source.getConnection())) await pause(retryMs);
      return true;
    }
    const { outcome, delivery } = result;
    if (outcome.ok || !mayHaveArrived(outcome.failure)) {
      const away = !outcome.ok && outcome.failure.message === appFailures.not_connected;
      if (away) {
        this.#hold();
        this.#update(key, { state: message.state, attempt: message.attempt });
      } else {
        this.#settle({ ...tried, delivery }, outcome);
        if (!outcome.ok && canRecover(source, session)) {
          const draft = draftFor(session.id, this.place.machine);
          await folderRecovery(source, session).inspect(source, session, {
            kind: "draft",
            original: () => isOriginal(draft, tried),
            clearError: () => {
              if (draft.read().failure === outcome.failure.message) draft.update({ failure: null });
            },
          });
        }
      }
      if (outcome.ok) accepted?.();
      return !away;
    }
    this.#hold();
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
    else if (!listed || message.hidden) this.#update(message.key, { state: "waiting" });
    else {
      this.#update(message.key, { state: "unsure" });
      this.#release(message.key);
    }
    return true;
  }

  /** Gives the box back that waits for a message to be taken, once a person has to decide. */
  #release(key: string) {
    if (this.#taking !== key) return;
    this.#taking = undefined;
    this.#settled.delete(key);
    const draft = draftFor(this.place.session, this.place.machine);
    if (draft.read().taking === "send") draft.update({ taking: null });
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

function followUpWay({ agent }: Session, source: SessionSource) {
  const steer = knownAgent(source, agent)?.capabilities.steer ?? true;
  return followUpDelivery(source.getConnection(), steer);
}

/** With `starts`, the message was sent as the start of a turn and did not wait. */
async function handOver(
  message: UnsentMessage,
  session: Session,
  source: SessionSource,
  late: boolean,
  starts: boolean,
) {
  const text = fullText(message);
  const files = message.files.map(({ id }) => id);
  const connection = source.getConnection();
  const guarded = connection.source === "server" && hasFeature(connection, guardedEditsFeature);
  const quotes = hasFeature(connection, quotePlacesFeature)
    ? quoteLinks(message.excerpts, message.command)
    : [];
  const key = message.attempt === "keyed" ? message.key : undefined;
  const send = (delivery: UnsentMessage["delivery"]) => {
    const again = files.some((id) => message.again?.includes(id)) || undefined;
    const replaces = message.replaces?.item;
    if (replaces !== undefined && guarded)
      return source.send(
        session.id,
        text,
        delivery,
        files,
        again,
        key,
        replaces,
        quotes.length ? quotes : undefined,
        message.replaceThrough ?? 0,
      );
    if (quotes.length)
      return source.send(session.id, text, delivery, files, again, key, replaces, quotes);
    if (replaces !== undefined)
      return source.send(session.id, text, delivery, files, again, key, replaces);
    if (key || again) return source.send(session.id, text, delivery, files, again, key);
    if (files.length) return source.send(session.id, text, delivery, files);
    return source.send(session.id, text, delivery);
  };
  const chosen = message.delivery;
  if (message.replaces && connection.source === "server" && !guarded) {
    const through = message.replaceThrough ?? 0;
    let before: number | undefined;
    do {
      const page = await source.fetchTimeline(session.id, before).catch(() => undefined);
      if (!page) return;
      if (page.items.some((item) => item.id === key && item.kind === "user"))
        return { delivery: chosen, outcome: ok(undefined) };
      if (
        page.items.some(
          (item) =>
            item.seq > through &&
            (item.kind === "user" || (item.kind === "notice" && item.startsTurn)),
        )
      )
        return { delivery: chosen, outcome: failed<void>(newerMessagesText) };
      before = page.hasOlder ? page.items[0]?.seq : undefined;
    } while (before !== undefined && before > through);
  }
  const adapts = (late || starts) && !message.replaces;
  const whileRunning = starts ? followUpWay(session, source) : deliveryNow(chosen, true);
  const others = adapts ? [whileRunning, "queue" as const] : [];
  const running = agentRunning(session);
  let delivery = !adapts ? chosen : running ? whileRunning : deliveryNow(chosen, false);
  let outcome = await send(delivery);
  for (const other of others) {
    if (outcome.ok || !canGoOtherwise(outcome.failure)) break;
    if (starts && delivery === "start" && outcome.failure.code !== errorCode.sessionBusy) break;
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
  if (queue.value.some((entry) => entry.id === message.key)) return true;
  const { items } = await source.fetchTimeline(session);
  if (message.attempt !== "keyed" && message.attempt?.displayOnly)
    return items.some((item) => item.kind === "user" && item.id === message.key);
  return items.some(
    (item) => item.kind === "user" && arrivedAs(message, { ...item, at: item.time }),
  );
}

/** Puts a message into the box of the place, before what is there, and says why. */
function giveBack({ machine, session }: Place, message: UnsentMessage, failure: Failure) {
  const draft = draftFor(session, machine);
  const current = draft.read();
  draft.update({
    command: message.text ? message.command : current.command,
    text: [message.text, current.text].filter(Boolean).join("\n"),
    excerpts: joinExcerpts(message.excerpts, current.excerpts),
    chips: [...backAgain(uploaded(message.files, failure), message.again), ...current.chips],
    ...(session !== newSessionKey &&
      message.replaces &&
      !current.replaces && { replaces: message.replaces }),
    failure: failure.message,
    ...(failure.message === archivedText && { returnedOnArchive: true }),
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
  const saved = unsent.add({ ...message, excerpts: [], delivery: "start", state: "tried" });
  void unsent.send(source.forMachine?.(machine) ?? source);
  return saved;
}

/** Sends what waits for each computer as soon as it can be reached. */
export function sendUnsent(source: SessionSource) {
  const report = (machine: string) => {
    const own = source.forMachine ? source.forMachine(machine) : source;
    if (!own?.reportUnsent || !hasFeature(own.getConnection(), archiveAfterMergeFeature)) return;
    const sessions = draftSessions(machine);
    for (const row of machines.get(machine)?.values() ?? [])
      if (row.waiting) sessions.add(row.place.session);
    return own.reportUnsent(ownKept.app(), [...sessions]);
  };
  const changed = (machine: string) => void report(machine);
  unsentReporters.add(changed);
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
    for (const { machine, session } of savedPlaces()) {
      const own = back.get(machine);
      if (
        !own ||
        !session.startsWith(sideChatPrefix) ||
        !hasFeature(own.getConnection(), sideChatKeysFeature)
      )
        continue;
      void draftFor(session, machine).checkQuestion(own, sideChatParent(session));
    }
    for (const { machine, session } of unsentPlaces())
      if (back.has(machine)) unsentFor(session, machine);
    for (const [machine, own] of back) {
      const sendWaiting = () => {
        for (const unsent of machines.get(machine)?.values() ?? []) void unsent.send(own);
      };
      const reported = report(machine);
      if (reported) void reported.then(sendWaiting);
      else sendWaiting();
    }
  };
  send();
  const stops = [
    source.subscribe(send),
    source.subscribeConnection(send),
    watchUnsent(({ machine, session }) => unsentFor(session, machine).follow()),
  ];
  return () => {
    unsentReporters.delete(changed);
    for (const stop of stops) stop();
  };
}

export function resetUnsent() {
  machines.clear();
}
