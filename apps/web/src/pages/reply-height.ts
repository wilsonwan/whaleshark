/** How much of a tall page the reply shows, in CSS pixels. */
export const cutHeight = 460;
/** How much more a page may have before it is cut at all. */
export const cutSlack = 60;
const minHeight = 24;

export const isCut = (content: number) => content > cutHeight + cutSlack;

const fitted = (content: number) =>
  isCut(content) ? cutHeight : Math.max(minHeight, Math.ceil(content));

/** A change this soon after the frame's own, in milliseconds, may be the page's answer to it. */
export const echoMs = 400;
const maxEchoes = 4;

/**
  The height of a page's frame in the reply. It follows the page's content, except where the
  content follows the frame in turn: after a few such rounds the frame stands still until the
  content changes by itself.
*/
export class ReplyHeight {
  frame: number;
  content: number;
  #changedAt = Number.NEGATIVE_INFINITY;
  #echoes = 0;
  #held = false;
  #tried = false;
  constructor(frame: number, content = frame) {
    this.frame = frame;
    this.content = content;
  }
  #apply(height: number, now: number) {
    this.frame = height;
    this.#changedAt = now;
  }
  measured(content: number, now: number) {
    this.content = content;
    const next = fitted(content);
    if (next === this.frame) return;
    if (this.#held) {
      this.#held = false;
      this.#tried = false;
      this.#echoes = 0;
    } else if (now - this.#changedAt >= echoMs) this.#echoes = 0;
    else if (++this.#echoes >= maxEchoes) {
      this.#held = true;
      return;
    }
    this.#apply(next, now);
  }
  /** Whether `rested` is worth calling once nothing has changed for `echoMs`. */
  get unsettled() {
    return this.#held && !this.#tried;
  }
  /** Takes the last height once more, for a page that was only animating. */
  rested(now: number) {
    if (!this.unsettled) return;
    this.#held = false;
    this.#tried = true;
    this.#echoes = maxEchoes - 1;
    this.#apply(fitted(this.content), now);
  }
}
