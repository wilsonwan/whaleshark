import { hideKeys, maxWrittenLength } from "@whaleshark/protocol";
import {
  activeRecording,
  answerFiles,
  answerPlaces,
  savedAnswers,
  writeAnswer,
  type SavedAnswer,
  closeBox,
  Draft,
  draftFor,
  keepWords,
  machineOf,
  stopRecording,
} from "../composer";
import { newKey, ready, type Failure, type SessionSource } from "../sessions";
import type { TimelineItem } from "../timeline";
import { questionBody, type Question, type RequestSummary } from "./model";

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

type RequestItem = Extract<TimelineItem, { kind: "request" }>;

function sentFiles(item?: RequestItem) {
  return new Set(
    item && "answers" in item
      ? item.answers.flatMap((answer) => answer.attachments?.map((file) => file.id) ?? [])
      : [],
  );
}

function recover(answer: SavedAnswer, box: Draft, place: Answering["place"], sent = sentFiles()) {
  if (!writeAnswer(place, answer)) return;
  const files = answer.files?.flat().filter(({ file }) => !sent.has(file.id)) ?? [];
  if (files.length) box.update({ chips: [...box.read().chips, ...files] });
  const words = answer.prefilled ? "" : answer.fields.filter((text) => text.trim()).join("\n");
  const reason = answer.questions === null ? closedApprovalText : closedText;
  if (words) keepWords(box, words, { note: `${reason} ${keptText}` });
}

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
  #ended = false;
  #restored = false;
  #stored: SavedAnswer | undefined;
  #dirty = new Set<number>();
  #knownFiles = new Set<string>();
  #sent = sentFiles();
  #project: string | undefined;
  #questions: string | null = null;
  #prefills = new Map<Draft, string>();
  readonly request: Placed;
  readonly place: { machine: string; session: string };

  constructor(
    machine: string,
    session: string,
    request: Placed,
    project: string | undefined,
    messageBox: () => Draft | undefined,
    touched: () => void,
  ) {
    this.machine = machine;
    this.#project = project;
    this.place = { machine, session };
    this.request = request;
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

  get hasAnswerFiles() {
    return this.#knownFiles.size > 0 || !!this.#current()?.files?.some((row) => row.length);
  }

  get hasUnsentWriting() {
    return (
      !this.#state.wordsTaken &&
      (this.#instead?.occupied ||
        this.#fields.some((field) => {
          const { text, chips } = field.read();
          return (
            field.occupied &&
            (text !== this.#prefills.get(field) || chips.length > 0 || !!activeRecording(field))
          );
        }))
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
    if (change.sending && this.#stored !== undefined && writeAnswer(this.place, this.#stored))
      this.#stored = undefined;
    if (change.sending === null && !change.wordsTaken && !this.#current()) this.#save();
    for (const listener of this.#listeners) listener();
    if (this.#closed && this.#state.sending === null) this.#end();
  }

  restore(questions: readonly Question[], approval: boolean) {
    if (this.#restored) return;
    const saved = this.#current();
    if (saved) {
      const fields = approval ? [this.insteadField()] : this.#fields;
      if (
        saved.questions === this.#questions &&
        saved.fields.length === fields.length &&
        saved.chosen.every((row, i) => row.every((index) => !!questions[i]?.options[index]))
      ) {
        saved.fields.forEach((text, i) =>
          fields[i]!.update({ text, chips: saved.files?.[i] ?? [] }),
        );
        this.#stored = saved;
        this.#knownFiles = new Set(saved.files?.flat().map(({ file }) => file.id));
        this.update({ chosen: saved.chosen });
      } else {
        const box = this.#messageBox();
        if (box) recover(saved, box, this.place);
      }
    }
    this.#restored = true;
  }

  #current() {
    return savedAnswers(this.place).find(
      ({ id, seq }) => id === this.request.id && seq === this.request.seq,
    );
  }

  #save(edited?: number, radio = false) {
    const { sending, wordsTaken } = this.#state;
    if (!this.#restored || this.#ended || sending || wordsTaken || this.#about.size > 1) return;
    if (edited !== undefined) this.#dirty.add(edited);
    const fields = this.#fields.length
      ? this.#fields.map((field) => field.read().text)
      : [this.#instead?.read().text ?? ""];
    const current = this.#fields.length ? this.#current() : undefined;
    if (
      current?.version !== this.#stored?.version &&
      (!current || current.questions === this.#questions)
    ) {
      this.#restored = false;
      const chosen = this.#state.chosen.map((row, i) =>
        this.#dirty.has(i) ? row : (current?.chosen[i] ?? []),
      );
      this.#fields.forEach((field, i) => {
        const { chips } = field.read();
        const latest = current?.files?.[i] ?? [];
        const added = latest.filter(({ file }) => !this.#knownFiles.has(file.id));
        if (radio && i === edited) {
          const box = this.#messageBox();
          if (added.length && box) box.update({ chips: [...box.read().chips, ...added] });
          return;
        }
        const kept = chips.filter(
          ({ file }) =>
            !("id" in file && typeof file.id === "string" && this.#knownFiles.has(file.id)) ||
            latest.some((row) => row.file.id === file.id),
        );
        const newer = current?.fields[i] !== this.#stored?.fields[i];
        if (!this.#dirty.has(i) || (kept.length && !fields[i] && newer))
          fields[i] = current?.fields[i] ?? "";
        if (fields[i] !== field.read().text || added.length || kept.length !== chips.length)
          field.update({ text: fields[i]!, chips: [...kept, ...added] });
      });
      this.update({ chosen });
      if (this.#fields.length) {
        this.#stored = current;
        this.#knownFiles = new Set(current?.files?.flat().map(({ file }) => file.id));
      }
      this.#restored = true;
    }
    const { chosen } = this.#state;
    const files = this.#fields.map((field) => answerFiles(field.read().chips));
    const hasFiles = files.some((row) => row.length);
    const unchanged = fields.every(
      (text, i) => text === (this.#prefills.get(this.#fields[i]!) ?? ""),
    );
    if (!hasFiles && unchanged && !chosen.some((row) => row.length)) {
      if (this.#stored && !writeAnswer(this.place, this.#stored)) return;
      this.#stored = undefined;
      this.#knownFiles.clear();
      this.#dirty.clear();
      return;
    }
    const answer: SavedAnswer = {
      version: newKey(),
      id: this.request.id,
      seq: this.request.seq,
      project: this.#project,
      questions: this.#questions,
      chosen,
      fields: fields.map(hideKeys),
      ...(unchanged && this.#prefills.size > 0 && { prefilled: true }),
      ...(hasFiles && { files }),
    };
    if (writeAnswer(this.place, this.request, answer)) {
      this.#stored = answer;
      this.#knownFiles = new Set(files.flat().map(({ file }) => file.id));
      this.#dirty.clear();
    }
  }

  /** The written answer of each question. They are made once. */
  fieldsFor(questions: readonly Question[]): readonly Draft[] {
    if (this.#fields.length) return this.#fields;
    this.#questions = hideKeys(JSON.stringify(questions));
    this.#fields = questions.map((question, index) => {
      const field = new Draft(undefined, maxWrittenLength);
      if (question.piDialog?.method === "editor" && questionBody(question)) {
        const text = questionBody(question).replace(/\r\n?/g, "\n");
        this.#prefills.set(field, text);
        field.update({ text });
      }
      let displaced: readonly number[] | undefined;
      field.subscribe(() => {
        const { text, chips } = field.read();
        const chosen = this.#state.chosen[index] ?? [];
        const replaces = !question.multiple && (text !== "" || chips.length > 0);
        if (!activeRecording(field)) displaced = undefined;
        else if (replaces && chosen.length) displaced = chosen;
        this.#choose(index, replaces ? [] : (displaced ?? chosen));
      });
      return field;
    });
    return this.#fields;
  }

  /** What the agent should do instead. It is made once. */
  insteadField(): Draft {
    if (this.#instead) return this.#instead;
    const field = new Draft(undefined, maxWrittenLength);
    field.subscribe(() => {
      this.update({});
      this.#save();
    });
    this.#instead = field;
    return field;
  }

  choose(question: Question, index: number, options: readonly number[]) {
    const field = this.#fields[index]!;
    if (!question.multiple) {
      stopRecording(field, "cancel");
      for (const chip of field.read().chips)
        if (chip.state === "uploading") chip.controller.abort();
      this.#restored = false;
      field.update({ text: "", chips: [], failure: null });
      this.#restored = true;
    }
    this.#choose(index, options, !question.multiple);
  }

  #choose(index: number, options: readonly number[], radio = false) {
    this.update({
      chosen: this.#fields.map((_, at) =>
        at === index ? options : (this.#state.chosen[at] ?? []),
      ),
    });
    this.#save(index, radio);
  }

  /**
   * Ends what is still dictated once no answer is on its way. Written words that no answer took go
   * into the message box, and those still being dictated can be copied.
   */
  close(item?: RequestItem) {
    this.#sent = sentFiles(item);
    this.#closed = true;
    if (this.#state.sending === null) this.#end();
  }

  #end() {
    this.#closed = false;
    this.#ended = true;
    const current = this.#current();
    const superseded = current?.version !== this.#stored?.version;
    if (current) {
      const box = this.#messageBox();
      if (superseded && box) recover(current, box, this.place, this.#sent);
      else writeAnswer(this.place, current);
    }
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
        .filter(
          (field) => !closeBox(field, reason) && field.read().text !== this.#prefills.get(field),
        )
        .map((field) => field.read().text)
        .filter((text) => text.trim());
      const box = this.#messageBox();
      if (!box) return;
      for (const field of fields) field.moveFilesTo(box, this.#sent);
      if (!superseded && written.length)
        keepWords(box, written.join("\n"), { note: `${reason} ${keptText}` });
    };
    end(this.#fields, closedText);
    if (this.#instead) end([this.#instead], closedApprovalText);
  }
}

const kept = new WeakMap<SessionSource, Map<string, Set<Answering>>>();

/** The untouched ones of the cards on the page, so that two cards of one request share one. */
const fresh = new WeakMap<SessionSource, Map<string, { answering: Answering; cards: number }>>();

/** Counts a card that shows `answering`, until the returned function is called. */
export function showAnswering(source: SessionSource, place: string, answering: Answering) {
  const entry = fresh.get(source)?.get(place);
  if (entry?.answering !== answering) return;
  entry.cards++;
  return () => {
    entry.cards--;
    if (!entry.cards && fresh.get(source)?.get(place) === entry) fresh.get(source)!.delete(place);
  };
}

function matches(item: TimelineItem, { id, seq }: Placed): item is RequestItem {
  return item.kind === "request" && item.request === id && item.seq === seq;
}

/** Reads a request from the conversation of its session. Undefined when it is not there. */
export async function fetchRequest(source: SessionSource, session: string, request: Placed) {
  const { items } = await source.fetchTimeline(session, request.seq + 1);
  return items.find((item) => matches(item, request));
}

export function recoverAnswers(
  source: SessionSource,
  place: string,
  session: string,
  oldest: Placed | null,
  requests: readonly RequestItem[],
) {
  const machine = machineOf(source.getConnection());
  const location = { machine, session };
  for (const answer of savedAnswers(location)) {
    if ([...(kept.get(source)?.get(place) ?? [])].some((entry) => entry.isAbout(answer))) continue;
    const item = requests.find((row) => matches(row, answer));
    if (
      oldest &&
      (oldest.seq < answer.seq || (oldest.seq === answer.seq && oldest.id === answer.id)) &&
      (!item || item.outcome === "open")
    )
      continue;
    const finish = (closed?: RequestItem) =>
      recover(answer, draftFor(session, machine), location, sentFiles(closed));
    if (!item && answer.files?.some((row) => row.length))
      void fetchRequest(source, session, answer).then(finish, () => {});
    else finish(item);
  }
}

export function separateApproval(
  source: SessionSource,
  place: string,
  session: string,
  first: Placed,
) {
  const held = [...(kept.get(source)?.get(place) ?? [])];
  const saved = savedAnswers({ machine: machineOf(source.getConnection()), session });
  const single = saved.some(({ id, seq }) => id === first.id && seq === first.seq);
  return (other: Placed) =>
    single ||
    held.some((entry) => entry.isAbout(other) && !entry.isAbout(first)) ||
    (first.id !== other.id && saved.some(({ id, seq }) => id === other.id && seq === other.seq));
}

export function unsentAnswerCount(source: SessionSource, machine: string) {
  const own = source.forMachine?.(machine);
  const pending = new Set<string>();
  const key = (session: string, { id, seq }: Placed) => JSON.stringify([session, id, seq]);
  for (const place of answerPlaces()) {
    if (place.machine !== machine) continue;
    for (const answer of savedAnswers(place)) pending.add(key(place.session, answer));
  }
  for (const view of new Set([source, own])) {
    if (!view) continue;
    for (const group of kept.get(view)?.values() ?? [])
      for (const answer of group)
        if (answer.machine === machine && answer.hasUnsentWriting)
          pending.add(key(answer.place.session, answer.request));
  }
  return pending.size;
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
  const onPage = fresh.get(source) ?? new Map<string, { answering: Answering; cards: number }>();
  fresh.set(source, onPage);
  const shared = onPage.get(place)?.answering;
  if (shared?.request.id === request.id && shared.request.seq === request.seq) return shared;
  let tracked = false;
  const machine = machineOf(source.getConnection());
  const messageBox = () =>
    source.getState()?.sessions.some(({ id }) => id === session)
      ? draftFor(session, machine)
      : undefined;
  const project = source.getState()?.sessions.find((entry) => entry.id === session)?.project;
  const answering = new Answering(machine, session, request, project, messageBox, () => {
    if (tracked) return;
    tracked = true;
    onPage.delete(place);
    group.add(answering);
    bySession.set(place, group);
    const stops = [source.subscribe(check), source.subscribeConnection(check)];
    let omitted = false;
    let fetching = false;
    function check() {
      if (!ready(source.getConnection())) {
        if (answering.read().busy) answering.update({ busy: false, sending: null });
        return;
      }
      const state = source.getState();
      if (!state) return;
      const entry = state.sessions.find((entry) => entry.id === session);
      const current = entry?.request;
      if (current && (answering.isAbout(current) || current.seq < request.seq)) return;
      if (entry && answering.hasAnswerFiles) {
        if (!omitted || fetching) return;
        fetching = true;
        void fetchRequest(source, session, request).then(
          (item) => {
            fetching = false;
            if (item?.outcome !== "open") finish(item);
          },
          () => {
            fetching = false;
          },
        );
        return;
      }
      finish();
    }
    function finish(item?: RequestItem) {
      if (!group.delete(answering)) return;
      for (const stop of stops) stop();
      if (!group.size) bySession.delete(place);
      answering.close(item);
    }
    const oldest = source.getState()?.sessions.find((entry) => entry.id === session)?.request;
    if (oldest && (oldest.kind === "question" || oldest.seq < request.seq)) {
      stops.push(
        source.subscribeTimeline(session, {
          item(item) {
            if (matches(item, request) && item.outcome !== "open") finish(item);
          },
          reload(page) {
            const item = page.items.find((row) => matches(row, request));
            omitted = !item;
            if (item && item.outcome !== "open") finish(item);
            else if (omitted) check();
          },
        }),
      );
    }
  });
  onPage.set(place, { answering, cards: 0 });
  return answering;
}
