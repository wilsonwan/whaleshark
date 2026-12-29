import { useLayoutEffect } from "react";
import { Draft } from "./drafts";
import { joinExcerpts, sameExcerpt, sameWords, withComment, type Excerpt } from "./excerpts";

/** Words that wait in a message box and can take a comment there. */
export interface Asked {
  box: Draft;
  /** The words as they stand in the box. */
  label: Excerpt;
  /** Whether they were put there just now. */
  added: boolean;
  /** The session whose box it is. */
  session: string;
}

/** Puts words into a message box, where the same words may wait already. */
export function putInBox(box: Draft, session: string, excerpt: Excerpt): Asked {
  const { excerpts } = box.read();
  const known = excerpts.find((other) => sameWords(other, excerpt));
  box.update({ excerpts: joinExcerpts(excerpts, [excerpt]), failure: null });
  return { box, session, label: known ?? excerpt, added: !known };
}

/** The comment on words in a message box, which are kept with it from the first letter. */
export class Comment {
  readonly words = new Draft();
  readonly #box: Draft;
  readonly #before: Excerpt;
  readonly #added: boolean;
  #label: Excerpt;
  #cancelled = false;

  constructor({ box, label, added }: Asked) {
    this.#box = box;
    this.#before = label;
    this.#label = label;
    this.#added = added;
    this.words.update({ text: label.comment ?? "" });
    this.words.subscribe(() => this.#keep());
  }

  #place() {
    const { excerpts } = this.#box.read();
    const at = excerpts.indexOf(this.#label);
    return at < 0 ? excerpts.findIndex((other) => sameWords(other, this.#label)) : at;
  }

  #put(label: Excerpt | undefined) {
    const at = this.#place();
    const { excerpts } = this.#box.read();
    if (label) this.#label = label;
    const change = label ? [label] : [];
    const next = at < 0 ? joinExcerpts(excerpts, change) : excerpts.toSpliced(at, 1, ...change);
    this.#box.update({ excerpts: next, failure: null });
  }

  #keep() {
    const label = withComment(this.#label, this.words.read().text);
    if (!this.#cancelled && !sameExcerpt(label, this.#label)) this.#put(label);
  }

  /** Whether the words still wait in the box. */
  get waits() {
    return this.#place() >= 0;
  }

  /** Leaves the box as it was before the words were asked about. */
  cancel() {
    this.#cancelled = true;
    if (this.waits) this.#put(this.#added ? undefined : this.#before);
  }

  /** Makes one label of two that now say the same about the same words. */
  settle() {
    const { excerpts } = this.#box.read();
    const joined = joinExcerpts(excerpts, []);
    if (joined.length < excerpts.length) this.#box.update({ excerpts: joined });
  }
}

const sends = new WeakMap<Draft, () => void>();

/** Lets a comment on words in the box of a draft send its message. */
export function useBoxSend(box: Draft, send: () => void) {
  useLayoutEffect(() => {
    sends.set(box, send);
    return () => {
      if (sends.get(box) === send) sends.delete(box);
    };
  });
}

export const sendBox = (box: Draft) => sends.get(box)?.();
