import { maxFoundSessions, type FoundPlace } from "@whaleshark/protocol";
import type { Conversations, StoredSession } from "./conversations.ts";
import { writtenText } from "./conversations.ts";
import type { SearchIndex } from "./index-file.ts";
import { lineAround } from "./line.ts";
import { maxKeyLength, phrasesOf } from "./words.ts";

export interface Found {
  places: FoundPlace[];
  complete: boolean;
}

const forgottenAtOnce = 200;
const catchUpMs = 150;
const findMs = 1500;
const maxTextsRead = 50_000;
const maxTriesPerSession = 5;

/** Fills the index from the conversations, and finds words with it. */
export class Searcher {
  #conversations: Conversations;
  #index: SearchIndex;

  constructor(conversations: Conversations, index: SearchIndex) {
    this.#conversations = conversations;
    this.#index = index;
  }

  /**
   * Brings the index up to date in small steps, the most recently active sessions first, and
   * pauses after each. Starting again goes on where an earlier run stopped.
   */
  *fill(): Generator<void, void> {
    const sessions = this.#conversations.sessions();
    yield* this.#forgetOthers(new Set(sessions.map(({ id }) => id)));
    const read = this.#index.sessions();
    for (const session of sessions) {
      if (read.get(session.id) === session.seq) continue;
      yield* this.#readSession(session);
    }
  }

  *#forgetOthers(kept: ReadonlySet<string>) {
    const gone = [...this.#index.sessions().keys()].filter((id) => !kept.has(id));
    for (const id of gone) {
      while (!this.#index.forget(id, forgottenAtOnce)) yield;
      yield;
    }
    yield* this.#index.clean();
  }

  *#readSession({ id, seq, cutAt }: StoredSession) {
    const read = this.#index.readTo(id) ?? { seq: 0, cutAt };
    let from = read.seq;
    // The first happens after the server went back to an earlier copy of its database.
    if (from > seq || read.cutAt !== cutAt) {
      while (!this.#index.forget(id, forgottenAtOnce)) yield;
      from = 0;
    }
    for (;;) {
      const { texts, to, done } = this.#conversations.changedAfter(id, from);
      from = done ? Math.max(to, seq) : to;
      this.#index.put(id, from, texts, cutAt);
      yield;
      if (done) return;
    }
  }

  find(query: string, project?: string, mission?: string): Found {
    const complete = this.#catchUp();
    const phrases = phrasesOf(query);
    if (phrases.length === 0) return { places: [], complete };
    const limits = [
      ...(project === undefined ? [] : [this.#conversations.sessionsIn(project)]),
      ...(mission === undefined ? [] : [this.#conversations.sessionsOfMission(mission)]),
    ];
    const places = new Map<string, FoundPlace>();
    const mayCollide = phrases.some(({ exact, keys }) =>
      keys.some(
        (key, i) =>
          key.length > maxKeyLength ||
          (key.length === maxKeyLength && (exact || i < keys.length - 1)),
      ),
    );
    const tries = new Map<string, number>();
    const until = performance.now() + findMs;
    let remaining = maxTextsRead;
    for (const { session, seq } of this.#index.find(phrases)) {
      if (remaining === 0 || performance.now() > until) break;
      if (!limits.every((allowed) => allowed.has(session))) continue;
      remaining--;
      if (places.has(session)) continue;
      const tried = tries.get(session) ?? 0;
      if (tried === maxTriesPerSession) continue;
      const item = this.#conversations.item(session, seq);
      const text = item && writtenText(item);
      const line = text && lineAround(text, phrases);
      if (!text || !mayCollide) tries.set(session, tried + 1);
      if (item && line) places.set(session, { session, item: item.id, seq, time: item.time, line });
      if (places.size === maxFoundSessions) break;
    }
    return { places: [...places.values()], complete };
  }

  #catchUp(): boolean {
    const until = performance.now() + catchUpMs;
    const steps = this.fill();
    while (!steps.next().done) if (performance.now() > until) return false;
    return true;
  }
}
