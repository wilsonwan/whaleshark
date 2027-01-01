import { ReviewReply } from "../sessions";
import { hideKeys, legacyAttachmentLimits } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { activeRecording, Draft, proofDrafts } from "../composer";
import type { ProofNote } from "./notes";

/** A place that the person marked. */
export type Mark = Omit<ProofNote, "text"> & {
  /** The picture that was marked, as a `data:` URL. */
  frame: string;
};

export interface Note extends Mark {
  id: number;
  words: Draft;
}

export const maxNotes = legacyAttachmentLimits.count;

const textOf = (note: Note) => note.words.read().text.trim();

/** The notes on one proof that wait to be sent. */
export class Review {
  readonly reply: ReviewReply;
  #notes: readonly Note[] = [];
  #chosen: Note | undefined;
  #sending = false;
  #failure: string | null = null;
  #saveFailed = false;
  #last = 0;
  #listeners = new Set<() => void>();

  unreadable = false;
  #stored: string | null = null;
  #hadNotes = false;
  #unwatch?: () => void;
  #place: { machine: string; session: string };

  constructor(place: { machine: string; session: string }) {
    this.#place = place;
    this.reply = new ReviewReply(() => this.#save());
    this.refresh();
  }

  refresh() {
    let raw: string | null;
    try {
      raw = proofDrafts.read(this.#place);
    } catch {
      this.#saveFailed = true;
      return undefined;
    }
    if (!this.unreadable && raw === this.#stored) return false;
    try {
      this.#chosen = undefined;
      this.#notes = [];
      this.reply.pending = undefined;
      if (raw) {
        const saved = JSON.parse(raw) as {
          last?: number;
          frames: string[];
          notes: (ProofNote & { id: number; frame: number })[];
          pending?: ReviewReply["pending"];
        };
        if (saved.last !== undefined && Number.isSafeInteger(saved.last))
          this.#last = Math.max(this.#last, saved.last);
        this.#notes = saved.notes.map(({ id, text, frame: index, ...mark }) => {
          const frame = saved.frames[index];
          if (
            !Number.isSafeInteger(id) ||
            typeof text !== "string" ||
            typeof frame !== "string" ||
            !Number.isFinite(mark.x) ||
            !Number.isFinite(mark.y)
          )
            throw new Error();
          this.#last = Math.max(this.#last, id);
          return this.#note({ ...mark, frame }, id, text);
        });
        if (typeof saved.pending?.content === "string" && typeof saved.pending.key === "string")
          this.reply.pending = saved.pending;
      }
      this.#hadNotes = this.#notes.length > 0;
      this.#stored = raw;
      this.unreadable = false;
      this.#failure = null;
    } catch {
      this.unreadable = true;
      this.#failure = "Could not read the notes on this device.";
    }
    this.#announce();
    return true;
  }

  #note(mark: Mark, id: number, text: string) {
    const words = new Draft();
    words.update({ text });
    words.subscribe(() => this.#changed());
    return { ...mark, id, words };
  }

  #save() {
    if (this.refresh() !== false) return;
    const frames: string[] = [];
    const notes = this.#notes.filter(textOf).map(({ words, frame, ...mark }) => {
      if (!frames.includes(frame)) frames.push(frame);
      return {
        ...mark,
        frame: frames.indexOf(frame),
        element: mark.element && hideKeys(mark.element),
        text: hideKeys(words.read().text),
      };
    });
    if (this.#hadNotes && !notes.length) this.reply.pending = undefined;
    this.#hadNotes = notes.length > 0;
    const reply = this.reply.pending;
    const pending = reply && { key: reply.key, content: hideKeys(reply.content) };
    try {
      const raw =
        notes.length || pending
          ? JSON.stringify({ notes, frames, pending, last: this.#last })
          : null;
      proofDrafts.write(this.#place, raw);
      this.#stored = raw;
      this.#saveFailed = false;
    } catch {
      this.#saveFailed = true;
    }
  }

  subscribe = (listener: () => void) => {
    if (!this.#listeners.size) {
      this.#unwatch = proofDrafts.watch((place) => {
        if (!this.isSending() && proofDrafts.keyOf(place) === proofDrafts.keyOf(this.#place))
          this.refresh();
      });
    }
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
      if (!this.#listeners.size) this.#unwatch?.();
    };
  };

  notes = () => this.#notes;
  /** The note whose box is open. */
  chosen = () => this.#chosen;

  isSending = () => this.#sending || this.#notes.some((note) => activeRecording(note.words)?.send);

  failure = () =>
    this.#failure ?? (this.#saveFailed ? "Could not save the notes on this device." : null);

  setSending(sending: boolean, failure: string | null = null) {
    this.#failure = failure;
    this.#sending = sending;
    if (!sending) this.refresh();
    this.#announce();
  }

  mark(mark: Mark): Note | undefined {
    if (this.unreadable || this.isSending()) return undefined;
    this.#chosen = undefined;
    this.#dropEmpty();
    if (this.#notes.length >= maxNotes) return undefined;
    const note = this.#note(mark, ++this.#last, "");
    const moment = ({ at = 0 }: Mark) => at;
    this.#notes = [...this.#notes, note].sort((a, b) => moment(a) - moment(b));
    this.#chosen = note;
    this.#announce();
    return note;
  }

  nameElement({ id }: Note, element: string) {
    this.#notes = this.#notes.map((note) => (note.id === id ? { ...note, element } : note));
    if (this.#chosen?.id === id) this.#chosen = this.#notes.find((note) => note.id === id);
    this.#changed();
  }

  choose(note: Note | undefined) {
    if (this.isSending()) return;
    this.#chosen = this.#notes.find(({ id }) => id === note?.id);
    this.#dropEmpty();
    this.#announce();
  }

  remove({ id }: Note) {
    if (this.isSending()) return;
    this.#notes = this.#notes.filter((note) => note.id !== id);
    if (this.#chosen?.id === id) this.#chosen = undefined;
    this.#changed();
  }

  /** Those that say something, as they go out. */
  written() {
    return this.#notes.flatMap(({ words: _words, ...mark }, index) => {
      const text = textOf(this.#notes[index]!);
      return text ? [{ ...mark, text }] : [];
    });
  }

  clear() {
    this.#notes = [];
    this.#chosen = undefined;
    this.#changed();
  }

  #dropEmpty() {
    this.#notes = this.#notes.filter(
      (note) => note === this.#chosen || textOf(note) || activeRecording(note.words),
    );
  }

  #changed() {
    this.#save();
    this.#announce();
  }

  #announce() {
    this.#notes = [...this.#notes];
    for (const listener of this.#listeners) listener();
  }
}

const reviews = new Map<string, Review>();

export function reviewOf(session: string, proof: string, machine = "local"): Review {
  const place = { machine, session: JSON.stringify([session, proof]) };
  const key = proofDrafts.keyOf(place);
  const cached = reviews.get(key);
  if (cached && !cached.isSending()) cached.refresh();
  const review = cached ?? new Review(place);
  if (!review.unreadable) reviews.set(key, review);
  return review;
}

export const resetReviews = () => reviews.clear();

export function useReview(review: Review) {
  const notes = useSyncExternalStore(review.subscribe, review.notes);
  const chosen = useSyncExternalStore(review.subscribe, review.chosen);
  const isSending = useSyncExternalStore(review.subscribe, review.isSending);
  const failure = useSyncExternalStore(review.subscribe, review.failure);
  return { notes, chosen, isSending, failure };
}
