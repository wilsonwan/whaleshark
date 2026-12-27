import { maxSessionPoints, type LostFiles } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import {
  focusComposer,
  putBack,
  sessionDraft,
  stopEditingSent,
  takeOut,
  type SentWords,
} from "../composer";
import { currentView, getHistory } from "../history";
import {
  mayHaveArrived,
  openSession,
  whenListed,
  type FilesGoingBack,
  type Outcome,
  type SessionSource,
} from "../sessions";

export interface Message extends SentWords {
  id: string;
}

/** Files with changes of uncertain origin that the person decides on. */
export interface Question {
  kind: "back" | "undo";
  lost: LostFiles;
  answer: (files: FilesGoingBack) => void;
}

interface Going {
  /** Whether an answer of the server is awaited. */
  busy: boolean;
  failure?: string;
  reconcile?: (back: boolean, items: readonly string[]) => void;
  question?: Question;
}

const still: Going = { busy: false };
const states = new WeakMap<SessionSource, Map<string, Going>>();
const listeners = new Set<() => void>();

const read = (source: SessionSource, session: string) => states.get(source)?.get(session) ?? still;

function set(source: SessionSource, session: string, going: Going) {
  const of = states.get(source) ?? new Map<string, Going>();
  states.set(source, of.set(session, going));
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const useGoing = (source: SessionSource, session: string) =>
  useSyncExternalStore(subscribe, () => read(source, session));

export const dismissQuestion = (source: SessionSource, session: string) =>
  set(source, session, still);

async function run(
  source: SessionSource,
  session: string,
  kind: Question["kind"],
  ask: (files?: FilesGoingBack) => Promise<Outcome<LostFiles | undefined>>,
  confirmed: (items: readonly string[]) => boolean,
  done: (listed?: readonly string[]) => void,
  files?: FilesGoingBack,
): Promise<void> {
  if (read(source, session).busy) return;
  set(source, session, { busy: true });
  const reply = await ask(files);
  if (!reply.ok) {
    const failed: Going = { busy: false, failure: reply.failure.message };
    if (mayHaveArrived(reply.failure)) {
      failed.reconcile = (back, items) => {
        if (read(source, session) !== failed || back !== (kind === "back") || !confirmed(items))
          return;
        set(source, session, still);
        done(items);
      };
    }
    return set(source, session, failed);
  }
  const lost = reply.value;
  if (lost) {
    const answer = (chosen: FilesGoingBack) =>
      void run(source, session, kind, ask, confirmed, done, chosen);
    return set(source, session, { busy: false, question: { kind, lost, answer } });
  }
  set(source, session, still);
  done();
}

/** Takes a message and all after it out of the conversation, and puts its words into the box. */
export const goBack = (
  source: SessionSource,
  session: string,
  message: Message,
  items: readonly string[],
) => {
  const index = items.indexOf(message.id);
  let previous = index > 0 ? items[index - 1] : undefined;
  const alreadyBack = source.getState()?.sessions.find((row) => row.id === session)?.wentBack;
  return run(
    source,
    session,
    "back",
    async (files) => {
      const reply = await source.goBack(session, message.id, files);
      if (reply.ok && !reply.value && index === 0) {
        const points = await source.sessionPoints(session);
        if (points.ok) previous = points.value.at(-1)?.item;
      }
      return reply;
    },
    (listed) => !listed.includes(message.id) && (!previous || listed.at(-1) === previous),
    (listed) => {
      const draft = sessionDraft(source, session);
      const { replaces } = draft.read();
      if (replaces && items.slice(index).includes(replaces.item)) stopEditingSent(draft);
      const { restored } = draft.read();
      if (alreadyBack && restored && restored.previous === items.at(-1)) takeOut(draft, restored);
      putBack(draft, message, message.id, { previous: listed?.at(-1) ?? previous });
      focusComposer(session, "end");
    },
  );
};

export const undoGoBack = (source: SessionSource, session: string) => {
  const draft = sessionDraft(source, session);
  const put = draft.read().restored;
  let matches = false;
  return run(
    source,
    session,
    "undo",
    async (files) => {
      if (put) {
        const points = await source.sessionPoints(session);
        matches = points.ok && points.value.at(-1)?.item === put.previous;
      }
      return source.undoGoBack(session, files);
    },
    (listed) => listed.length > 0,
    (listed) => {
      const current = draft.read().restored;
      if (put?.restoration && current?.restoration === put.restoration) {
        const outsideWindow =
          listed?.length === maxSessionPoints && (!put.previous || !listed.includes(put.previous));
        if (matches && (!listed || listed.includes(put.item) || outsideWindow))
          takeOut(draft, current);
        draft.update({ restored: undefined });
      }
      focusComposer(session);
    },
  );
};

/** Makes a session that goes on from the answer to a message, and opens it. */
export async function copyFrom(source: SessionSource, session: string, item: string) {
  if (read(source, session).busy) return;
  set(source, session, { busy: true });
  const reply = await source.copySession(session, item);
  set(source, session, reply.ok ? still : { busy: false, failure: reply.failure.message });
  if (!reply.ok) return;
  whenListed(
    source,
    reply.value,
    (copy) => {
      const view = currentView(getHistory());
      if (view.kind !== "session" || view.id !== session) return;
      openSession(source, copy);
      focusComposer(copy.id);
    },
    () => {},
  );
}
