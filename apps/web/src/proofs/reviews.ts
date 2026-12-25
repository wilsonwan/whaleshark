import { maxMessageAttachments } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { activeRecording, Draft } from "../composer";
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

export const maxNotes = maxMessageAttachments;

const textOf = (note: Note) => note.words.read().text.trim();

/** The notes on one proof that wait to be sent. */
export class Review {
  #notes: readonly Note[] = [];
  #chosen: Note | undefined;
  #last = 0;
  #listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  notes = () => this.#notes;
  /** The note whose box is open. */
  chosen = () => this.#chosen;

  mark(mark: Mark): Note | undefined {
    this.#chosen = undefined;
    this.#dropEmpty();
    if (this.#notes.length >= maxNotes) return undefined;
    const note = { ...mark, id: ++this.#last, words: new Draft() };
    note.words.subscribe(() => this.#announce());
    const moment = ({ at = 0 }: Mark) => at;
    this.#notes = [...this.#notes, note].sort((a, b) => moment(a) - moment(b));
    this.#chosen = note;
    this.#announce();
    return note;
  }

  nameElement({ id }: Note, element: string) {
    this.#notes = this.#notes.map((note) => (note.id === id ? { ...note, element } : note));
    if (this.#chosen?.id === id) this.#chosen = this.#notes.find((note) => note.id === id);
    this.#announce();
  }

  choose(note: Note | undefined) {
    this.#chosen = this.#notes.find(({ id }) => id === note?.id);
    this.#dropEmpty();
    this.#announce();
  }

  remove({ id }: Note) {
    this.#notes = this.#notes.filter((note) => note.id !== id);
    if (this.#chosen?.id === id) this.#chosen = undefined;
    this.#announce();
  }

  /** Those that say something, as they go out. */
  written(): (Mark & ProofNote)[] {
    return this.#notes.flatMap(({ words: _words, id: _id, ...mark }, index) => {
      const text = textOf(this.#notes[index]!);
      return text ? [{ ...mark, text }] : [];
    });
  }

  clear() {
    this.#notes = [];
    this.#chosen = undefined;
    this.#announce();
  }

  #dropEmpty() {
    this.#notes = this.#notes.filter(
      (note) => note === this.#chosen || textOf(note) || activeRecording(note.words),
    );
  }

  #announce() {
    this.#notes = [...this.#notes];
    for (const listener of this.#listeners) listener();
  }
}

const reviews = new Map<string, Review>();

/** Kept as long as the window is open, so that closing the review loses nothing. */
export function reviewOf(session: string, proof: string): Review {
  const key = JSON.stringify([session, proof]);
  const review = reviews.get(key) ?? new Review();
  reviews.set(key, review);
  return review;
}

export const resetReviews = () => reviews.clear();

export function useReview(review: Review) {
  const notes = useSyncExternalStore(review.subscribe, review.notes);
  const chosen = useSyncExternalStore(review.subscribe, review.chosen);
  return { notes, chosen };
}
