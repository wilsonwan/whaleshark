import type { LostFiles } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { focusComposer, putBack, sessionDraft, takeOut, type SentWords } from "../composer";
import { currentView, getHistory } from "../history";
import {
  openSession,
  whenListed,
  type FilesGoingBack,
  type Outcome,
  type SessionSource,
} from "../sessions";

export interface Message extends SentWords {
  id: string;
}

/** Files that the agent did not change, which the person decides on. */
export interface Question {
  kind: "back" | "undo";
  lost: LostFiles;
  answer: (files: FilesGoingBack) => void;
}

interface Going {
  /** Whether an answer of the server is awaited. */
  busy: boolean;
  failure?: string;
  question?: Question;
}

const still: Going = { busy: false };
const states = new WeakMap<SessionSource, Map<string, Going>>();
/** The words that going back put into the box. */
const words = new WeakMap<SessionSource, Map<string, string>>();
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
  done: () => void,
  files?: FilesGoingBack,
): Promise<void> {
  if (read(source, session).busy) return;
  set(source, session, { busy: true });
  const reply = await ask(files);
  if (!reply.ok) return set(source, session, { busy: false, failure: reply.failure.message });
  const lost = reply.value;
  if (lost) {
    const answer = (chosen: FilesGoingBack) => void run(source, session, kind, ask, done, chosen);
    return set(source, session, { busy: false, question: { kind, lost, answer } });
  }
  set(source, session, still);
  done();
}

/** Takes a message and all after it out of the conversation, and puts its words into the box. */
export const goBack = (source: SessionSource, session: string, message: Message) =>
  run(
    source,
    session,
    "back",
    (files) => source.goBack(session, message.id, files),
    () => {
      const draft = sessionDraft(source, session);
      const earlier = words.get(source)?.get(session);
      if (earlier !== undefined) takeOut(draft, earlier);
      putBack(draft, message);
      const of = words.get(source) ?? new Map<string, string>();
      words.set(source, of.set(session, message.text));
      focusComposer(session, "end");
    },
  );

export const undoGoBack = (source: SessionSource, session: string) =>
  run(
    source,
    session,
    "undo",
    (files) => source.undoGoBack(session, files),
    () => {
      const put = words.get(source)?.get(session);
      words.get(source)?.delete(session);
      if (put !== undefined) takeOut(sessionDraft(source, session), put);
      focusComposer(session);
    },
  );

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
