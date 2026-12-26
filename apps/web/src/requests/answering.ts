import { closeBox, Draft, draftFor, keepWords, machineOf, stopRecording } from "../composer";
import { ready, type Failure, type SessionSource } from "../sessions";
import type { Question, RequestSummary } from "./model";

export interface AnswerState {
  open: boolean;
  /** Whether an answer is on its way, or taken. */
  busy: boolean;
  /** The button whose answer is on its way. */
  sending: string | null;
  failure: Failure | null;
  /** Whether the server took what is written here. */
  wordsTaken: boolean;
  /** The options chosen for each question, by place. */
  chosen: ReadonlyArray<readonly number[]>;
  /** The id of the choice that says how far a yes reaches, once one was picked. */
  scope: string | null;
  /** The ids of the requests that a yes to several leaves out, and refuses. */
  refused: ReadonlySet<string>;
  /** The ids of the requests whose answer was taken, while others were not. */
  taken: ReadonlySet<string>;
}

const closedText = "The question no longer waits for an answer.";
const closedApprovalText = "The request no longer waits for an answer.";
const keptText = "What you wrote is in the box.";

const untouched: AnswerState = {
  open: true,
  busy: false,
  sending: null,
  failure: null,
  wordsTaken: false,
  chosen: [],
  scope: null,
  refused: new Set(),
  taken: new Set(),
};

type Placed = Pick<RequestSummary, "id" | "seq">;

/** What a person has done with a request, or with several shown as one. It never holds a secret. */
export class Answering {
  #state = untouched;
  readonly machine: string;
  #listeners = new Set<() => void>();
  #fields: Draft[] = [];
  #instead: Draft | undefined;
  #touched: () => void;
  #about = new Map<string, number>();
  #messageBox: () => Draft | undefined;
  #closed = false;

  constructor(
    machine: string,
    request: Placed,
    messageBox: () => Draft | undefined,
    touched: () => void,
  ) {
    this.machine = machine;
    this.#touched = touched;
    this.#messageBox = messageBox;
    this.add([request]);
  }

  /** Adds requests that are now shown with the first. */
  add(requests: readonly Placed[]) {
    for (const { id, seq } of requests) this.#about.set(id, seq);
  }

  isAbout = ({ id, seq }: Placed) => this.#about.get(id) === seq;

  /** Of `waiting`, those still to answer. Once an answer is on its way, no other joins them. */
  asked<T extends { request: string; seq: number }>(waiting: readonly T[]): readonly T[] {
    const { busy, taken } = this.#state;
    if (busy) return waiting.filter(({ request: id, seq }) => this.isAbout({ id, seq }));
    return waiting.filter(({ request }) => !taken.has(request));
  }

  get hasUnsentWriting() {
    return (
      !this.#state.wordsTaken &&
      (this.#instead?.occupied || this.#fields.some((field) => field.occupied))
    );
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
    if (this.#closed && this.#state.sending === null) this.#end();
  }

  /** The written answer of each question. They are made once. */
  fieldsFor(questions: readonly Question[]): readonly Draft[] {
    if (this.#fields.length) return this.#fields;
    this.#fields = questions.map((question, index) => {
      const field = new Draft();
      field.subscribe(() => {
        const replaces =
          !question.multiple && (field.read().text !== "" || field.read().chips.length > 0);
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
    const field = this.#fields[index]!;
    if (!question.multiple) {
      for (const chip of field.read().chips) field.remove(chip);
      field.update({ text: "", failure: null });
    }
    this.#choose(index, options);
  }

  #choose(index: number, options: readonly number[]) {
    this.update({
      chosen: this.#fields.map((_, at) =>
        at === index ? options : (this.#state.chosen[at] ?? []),
      ),
    });
  }

  /**
   * Ends what is still dictated once no answer is on its way. Written words that no answer took go
   * into the message box, and those still being dictated can be copied.
   */
  close() {
    this.#closed = true;
    if (this.#state.sending === null) this.#end();
  }

  #end() {
    this.#closed = false;
    const end = (fields: readonly Draft[], reason: string) => {
      if (this.#state.wordsTaken) {
        for (const field of fields) {
          stopRecording(field, "cancel");
          for (const chip of field.read().chips)
            if (chip.state === "uploading") chip.controller.abort();
        }
        return;
      }
      const written = fields
        .filter((field) => !closeBox(field, reason))
        .map((field) => field.read().text)
        .filter((text) => text.trim());
      const box = this.#messageBox();
      if (!box) return;
      for (const field of fields) field.moveFilesTo(box);
      if (written.length) keepWords(box, written.join("\n"), { note: `${reason} ${keptText}` });
    };
    end(this.#fields, closedText);
    if (this.#instead) end([this.#instead], closedApprovalText);
  }
}

const kept = new WeakMap<SessionSource, Map<string, Set<Answering>>>();

export function separateApproval(
  source: SessionSource,
  place: string,
  first: Placed,
  other: Placed,
) {
  return [...(kept.get(source)?.get(place) ?? [])].some(
    (entry) => entry.isAbout(other) && !entry.isAbout(first),
  );
}

export function unsentAnswerCount(source: SessionSource, machine: string) {
  const own = source.forMachine?.(machine);
  let count = 0;
  for (const view of new Set([source, own])) {
    if (!view) continue;
    for (const group of kept.get(view)?.values() ?? [])
      for (const answer of group)
        if (answer.machine === machine && answer.hasUnsentWriting) count++;
  }
  return count;
}

/**
  The answering of what a session waits with, whose oldest request is `request`. Once touched it is
  kept until the last request it is about closes, also while its session is not shown and while the
  connection is away. `place` names the session and where it runs.
*/
export function answeringOf(
  source: SessionSource,
  place: string,
  session: string,
  request: Placed,
): Answering {
  const bySession = kept.get(source) ?? new Map<string, Set<Answering>>();
  kept.set(source, bySession);
  const group = bySession.get(place) ?? new Set<Answering>();
  const held = [...group].find((entry) => entry.isAbout(request));
  if (held) return held;
  let tracked = false;
  const machine = machineOf(source.getConnection());
  const messageBox = () =>
    source.getState()?.sessions.some(({ id }) => id === session)
      ? draftFor(session, machine)
      : undefined;
  const answering = new Answering(machine, request, messageBox, () => {
    if (tracked) return;
    tracked = true;
    group.add(answering);
    bySession.set(place, group);
    const stops = [source.subscribe(check), source.subscribeConnection(check)];
    function check() {
      if (!ready(source.getConnection())) {
        if (answering.read().busy) answering.update({ busy: false, sending: null });
        return;
      }
      const state = source.getState();
      if (!state) return;
      const current = state.sessions.find((entry) => entry.id === session)?.request;
      if (current && (answering.isAbout(current) || current.seq < request.seq)) return;
      finish();
    }
    function finish() {
      group.delete(answering);
      for (const stop of stops) stop();
      if (!group.size) bySession.delete(place);
      answering.close();
    }
    const oldest = source.getState()?.sessions.find((entry) => entry.id === session)?.request;
    if (oldest && oldest.seq < request.seq)
      stops.push(
        source.subscribeTimeline(session, {
          item(item) {
            if (item.kind === "request" && item.request === request.id && item.outcome !== "open")
              finish();
          },
          reload(page) {
            if (
              page.items.some(
                (item) =>
                  item.kind === "request" && item.request === request.id && item.outcome !== "open",
              )
            )
              finish();
          },
        }),
      );
  });
  return answering;
}
