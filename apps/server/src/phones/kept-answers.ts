/** Answers to questions that have a cost, each kept for a while and asked by one at a time. */
export class KeptAnswers<T> {
  readonly #now: () => number;
  readonly #kept = new Map<string, { answer: T; until: number }>();
  readonly #asking = new Map<string, Promise<unknown>>();

  /** `now` is a time in milliseconds that never goes back. */
  constructor(now: () => number) {
    this.#now = now;
  }

  /** `keepMs` says for how long an answer holds: 0 for one that the next caller asks for again. */
  async get(question: string, ask: () => Promise<T>, keepMs: (answer: T) => number): Promise<T> {
    while (this.#asking.has(question)) await this.#asking.get(question);
    for (const [other, { until }] of this.#kept) if (until <= this.#now()) this.#kept.delete(other);
    const kept = this.#kept.get(question);
    if (kept) return kept.answer;
    const asking = Promise.resolve()
      .then(ask)
      .then((answer) => {
        const ms = keepMs(answer);
        if (ms > 0) this.#kept.set(question, { answer, until: this.#now() + ms });
        return answer;
      })
      .finally(() => this.#asking.delete(question));
    this.#asking.set(
      question,
      asking.catch(() => {}),
    );
    return asking;
  }
}
