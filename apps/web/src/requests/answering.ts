import { closeBox, Draft, stopRecording } from "../composer";
import { ready, type Failure, type SessionSource } from "../sessions";
import type { Question, RequestSummary } from "./model";

export interface AnswerState {
  open: boolean;
  /** Whether an answer is on its way, or taken. */
  busy: boolean;
  /** The button whose answer is on its way. */
  sending: string | null;
  failure: Failure | null;
  /** The options chosen for each question, by place. */
  chosen: ReadonlyArray<readonly number[]>;
  /** The id of the choice that says how far a yes reaches, once one was picked. */
  scope: string | null;
}

const closedText = "The question no longer waits for an answer.";
const closedApprovalText = "The request no longer waits for an answer.";

const untouched: AnswerState = {
  open: true,
  busy: false,
  sending: null,
  failure: null,
  chosen: [],
  scope: null,
};

/** What a person has done with a request so far. It never holds a secret. */
export class Answering {
  #state = untouched;
  #listeners = new Set<() => void>();
  #fields: Draft[] = [];
  #instead: Draft | undefined;
  #touched: () => void;

  constructor(touched: () => void) {
    this.#touched = touched;
  }

  read = () => this.#state;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  update(change: Partial<AnswerState>) {
    this.#touched();
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  /** The written answer of each question. They are made once. */
  fieldsFor(questions: readonly Question[]): readonly Draft[] {
    if (this.#fields.length) return this.#fields;
    this.#fields = questions.map((question, index) => {
      const field = new Draft();
      field.subscribe(() => {
        const replaces = !question.multiple && field.read().text !== "";
        this.#choose(index, replaces ? [] : (this.#state.chosen[index] ?? []));
      });
      return field;
    });
    return this.#fields;
  }

  /** What the agent should do instead. It is made once. */
  insteadField(): Draft {
    if (this.#instead) return this.#instead;
    const field = new Draft();
    field.subscribe(() => this.update({}));
    this.#instead = field;
    return field;
  }

  choose(question: Question, index: number, options: readonly number[]) {
    this.#choose(index, options);
    const field = this.#fields[index]!;
    if (!question.multiple && field.read().text) field.update({ text: "" });
  }

  #choose(index: number, options: readonly number[]) {
    this.update({
      chosen: this.#fields.map((_, at) =>
        at === index ? options : (this.#state.chosen[at] ?? []),
      ),
    });
  }

  /** Ends what is still dictated. Words that no answer took can be copied. */
  close() {
    const end = (field: Draft, text: string) => {
      if (this.#state.busy) stopRecording(field, "cancel");
      else closeBox(field, text);
    };
    for (const field of this.#fields) end(field, closedText);
    if (this.#instead) end(this.#instead, closedApprovalText);
  }
}

const kept = new WeakMap<SessionSource, Map<string, Answering>>();

/**
  The answering of a request. Once touched it is kept until the request closes, also while its
  session is not shown and while the connection is away.
*/
export function answeringOf(
  source: SessionSource,
  key: string,
  session: string,
  request: Pick<RequestSummary, "id" | "seq">,
): Answering {
  const byRequest = kept.get(source) ?? new Map<string, Answering>();
  kept.set(source, byRequest);
  const held = byRequest.get(key);
  if (held) return held;
  let tracked = false;
  const answering = new Answering(() => {
    if (tracked) return;
    tracked = true;
    byRequest.set(key, answering);
    const stops = [source.subscribe(check), source.subscribeConnection(check)];
    function check() {
      if (!ready(source.getConnection())) {
        if (answering.read().busy) answering.update({ busy: false, sending: null });
        return;
      }
      const state = source.getState();
      if (!state) return;
      const current = state.sessions.find((entry) => entry.id === session)?.request;
      if (current?.id === request.id && current.seq === request.seq) return;
      for (const stop of stops) stop();
      if (byRequest.get(key) === answering) byRequest.delete(key);
      answering.close();
    }
  });
  return answering;
}
