import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  maxRulesShownLength,
  missionLimits,
  quoteLinksSchema,
  startsWithCommand,
  type ItemContent,
  type QuoteLink,
} from "@whaleshark/protocol";
import { cutString } from "../item-size.ts";
import { MethodError } from "../method-error.ts";
import { ActionError, type Sessions } from "../sessions.ts";
import type { SessionClock } from "../timeline.ts";
import { plain } from "./person-message.ts";
import { newId, type MissionStore, type StoredMission } from "./store.ts";

export interface RuleEdit {
  /** Stands exactly once in the rules. Without it, `new` is added at the end. */
  old?: string | undefined;
  new: string;
}

const invalid = (message: string) => new ActionError("invalid_input", message);
const isBlank = (text: string) => !/\S/u.test(text);

function added(rules: string, text: string): string {
  if (isBlank(text)) throw invalid("An edit without old adds a rule, so new needs words");
  const line = text.replace(/^[\r\n]+/u, "");
  return rules === "" || rules.endsWith("\n") ? rules + line : `${rules}\n${line}`;
}

/**
 * Without a piece of the text, and without its line when nothing else stood there. A line break at
 * the edge of the piece never lets two lines run together.
 */
function takenOut(rules: string, start: number, end: number): string {
  const lineStart = start === 0 ? 0 : rules.lastIndexOf("\n", start - 1) + 1;
  const nextBreak = rules.indexOf("\n", end);
  const lineEnd = nextBreak < 0 ? rules.length : nextBreak;
  const before = rules.slice(lineStart, start);
  const after = rules.slice(end, lineEnd);
  const piece = rules.slice(start, end);
  const first = /^\r?\n/u.exec(piece)?.[0].length ?? 0;
  const last = /\r?\n$/u.exec(piece)?.[0].length ?? 0;
  const without = (from: number, to: number) => rules.slice(0, from) + rules.slice(to);
  if (first) return last || !isBlank(after) ? without(start + first, end) : without(start, lineEnd);
  if (last) return isBlank(before) ? without(lineStart, end) : without(start, end - last);
  if (!isBlank(before + after)) return without(start, end);
  return nextBreak < 0
    ? rules.slice(0, lineStart).replace(/\r?\n$/u, "")
    : without(lineStart, nextBreak + 1);
}

/** The rules after all edits, one after the other. Everything that no edit names stays to the letter. */
export function editedRules(rules: string, edits: readonly RuleEdit[]): string {
  let text = rules;
  for (const [index, edit] of edits.entries()) {
    if (edit.old === undefined) {
      text = added(text, edit.new);
      continue;
    }
    const at = text.indexOf(edit.old);
    if (at < 0 || text.includes(edit.old, at + 1))
      throw invalid(
        `Nothing was changed. The old text of edit ${index + 1} stands ${at < 0 ? "nowhere" : "more than once"} in the rules. Read them with mission_read and take ${at < 0 ? "the exact words" : "a longer piece"}`,
      );
    const end = at + edit.old.length;
    text =
      edit.new === "" ? takenOut(text, at, end) : text.slice(0, at) + edit.new + text.slice(end);
  }
  if (text === rules) throw invalid("The rules say this already, so nothing was changed");
  const over = Array.from(text).length - missionLimits.rules;
  if (over > 0)
    throw invalid(
      `Nothing was changed. The rules would be ${over} ${over === 1 ? "character" : "characters"} too long. Tell the person, and shorten nothing by yourself`,
    );
  return text;
}

const quotedLine = /^\s*>/u;
/** The first line of a block of code. One of backticks has none after them. */
const fence = /^\s*(?:(?:[-*+]|\d+[.)])\s+)*(`{3,}(?!.*`)|~{3,})/u;
/** A quotation mark that an empty line follows, as after the question of a card. */
const questionEnd = /”[^\S\n]*\n[^\S\n]*\n/gu;

/**
 * The pieces of a message that the person wrote there: without quoted lines, without blocks of
 * code and without the question of a card that it answers.
 */
export function ownWords(text: string, quotes: readonly QuoteLink[] = []): string[] {
  const card = text.trimStart().startsWith("“")
    ? [...text.matchAll(questionEnd)].at(-1)
    : undefined;
  const begins = card ? card.index + card[0].length : 0;
  const gone = quotes.map(({ start, end }) => [start, end] as const);
  let open: string | undefined;
  let at = begins;
  for (const line of text.slice(begins).split(/(?<=\n|\r(?!\n))/u)) {
    const mark = open === undefined ? fence.exec(line)?.[1] : undefined;
    const isQuoted = open === undefined && quotedLine.test(line);
    if (open !== undefined || mark !== undefined || isQuoted) gone.push([at, at + line.length]);
    const words = line.trim();
    if (open === undefined) open = isQuoted ? undefined : mark;
    else if (words.length >= open.length && words === open[0]!.repeat(words.length))
      open = undefined;
    at += line.length;
  }
  const pieces: string[] = [];
  let from = begins;
  for (const [start, end] of gone.sort(([a], [b]) => a - b)) {
    if (start > from) pieces.push(text.slice(from, start));
    from = Math.max(from, end);
  }
  pieces.push(text.slice(from));
  return pieces.filter((piece) => !isBlank(piece));
}

export const asksWith = (asked: string, text: string, quotes?: readonly QuoteLink[]) =>
  ownWords(text, quotes).some((piece) => plain(piece).includes(plain(asked)));

/** A line break at the end of a text ends its last line and begins no other. */
const linesOf = (text: string) => (text === "" ? [] : text.replace(/\n$/u, "").split("\n"));

/** Above this many pairs of lines, all between the first and the last change counts as changed. */
const maxCompared = 4_000_000;

/** The whole lines in which two texts differ, in their order. */
export function changedLines(
  before: string,
  after: string,
): { added: string[]; removed: string[] } {
  let old = linesOf(before);
  let now = linesOf(after);
  let same = 0;
  while (same < old.length && same < now.length && old[same] === now[same]) same++;
  old = old.slice(same);
  now = now.slice(same);
  while (old.length && now.length && old.at(-1) === now.at(-1)) {
    old.pop();
    now.pop();
  }
  if (old.length * now.length > maxCompared) return { added: now, removed: old };
  const width = now.length + 1;
  const common = new Uint16Array((old.length + 1) * width);
  for (let i = old.length - 1; i >= 0; i--)
    for (let j = now.length - 1; j >= 0; j--)
      common[i * width + j] =
        old[i] === now[j]
          ? common[(i + 1) * width + j + 1]! + 1
          : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
  const added: string[] = [];
  const removed: string[] = [];
  let i = 0;
  let j = 0;
  while (i < old.length || j < now.length) {
    if (i < old.length && j < now.length && old[i] === now[j]) {
      i++;
      j++;
    } else if (
      j === now.length ||
      (i < old.length && common[(i + 1) * width + j]! >= common[i * width + j + 1]!)
    )
      removed.push(old[i++]!);
    else added.push(now[j++]!);
  }
  return { added, removed };
}

/**
 * The rules without one change that was made to them, also after others. Undefined when it cannot be
 * taken out alone: the lines that it added have to stand there exactly once, together and whole.
 */
export function withoutChange(
  rules: string,
  { before, after }: { before: string; after: string },
): string | undefined {
  if (rules === after) return before;
  const { added, removed } = changedLines(before, after);
  if (!added.length) return undefined;
  const lines = rules.split("\n");
  const places = lines.flatMap((_, at) =>
    added.every((line, index) => lines[at + index] === line) ? at : [],
  );
  if (places.length !== 1) return undefined;
  const result = lines.toSpliced(places[0]!, added.length, ...removed).join("\n");
  return Array.from(result).length <= missionLimits.rules ? result : undefined;
}

type Notice = Extract<ItemContent, { kind: "notice" }>;

const shown = (lines: readonly string[]) => {
  const text = lines.join("\n");
  return isBlank(text) ? "" : cutString(text, maxRulesShownLength);
};

export const rulesChangedText =
  "The rules of the project were changed, as you asked. You can read and change them under Rules.";
export const rulesUndoneText =
  "The change of the rules of the project was undone. You can read and change them under Rules.";

const undone = (line: Notice): Notice => ({
  ...line,
  text: rulesUndoneText,
  ...(line.rules && { rules: { ...line.rules, undone: true } }),
});

interface Options {
  db: DatabaseSync;
  store: MissionStore;
  sessions: Pick<Sessions, "addNoticeWith" | "rewriteNoticeWith">;
  clock: SessionClock;
}

/** The kinds of items that Whaleshark itself writes into a chat. */
const ours: ReadonlySet<unknown> = new Set(["notice", "turn-end"]);

/** The changes that coordinators made to the rules, with every earlier text of them. */
export class RuleChanges {
  readonly #options: Options;

  constructor(options: Options) {
    this.#options = options;
    options.db.exec(`CREATE TABLE IF NOT EXISTS mission_rule_changes (
      mission TEXT NOT NULL REFERENCES missions (id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      session TEXT NOT NULL,
      item TEXT NOT NULL,
      message TEXT NOT NULL,
      asked TEXT NOT NULL,
      old_rules TEXT NOT NULL,
      new_rules TEXT NOT NULL,
      at INTEGER NOT NULL,
      undone_at INTEGER,
      PRIMARY KEY (mission, id),
      UNIQUE (mission, message)
    ) STRICT;`);
  }

  /**
   * The messages of the person that the coordinator works on, the newest first: the last one, and
   * those before it with nothing of the agent or of anybody else in between. It throws when the
   * last one is not of the person.
   */
  #asking(session: string) {
    const rows = this.#options.db
      .prepare(
        `SELECT id, json_extract(body, '$.kind') AS kind, json_extract(body, '$.text') AS text,
          json_extract(body, '$.quotes') AS quotes,
          coalesce(json_extract(body, '$.from'), json_extract(body, '$.automatic'),
            json_extract(body, '$.news'), json_extract(body, '$.startsTurn')) AS other,
          json_extract(body, '$.details.kind') AS asks
        FROM timeline_items WHERE session_id=?
          AND coalesce(json_extract(body, '$.automatic'), '') <> 'limit-reset'
        ORDER BY seq DESC`,
      )
      .iterate(session);
    const messages: { id: string; text: string; quotes: QuoteLink[] }[] = [];
    for (const { id, kind, text, quotes, other, asks } of rows) {
      if (kind === "user" && other === null) {
        const links = quoteLinksSchema.safeParse(
          typeof quotes === "string" ? JSON.parse(quotes) : [],
        );
        messages.push({ id: String(id), text: String(text), quotes: links.data ?? [] });
      } else if (kind === "user" || (kind === "notice" && other !== null)) break;
      else if (messages.length && !(ours.has(kind) || (kind === "request" && asks === "trust")))
        break;
    }
    if (!messages.length || startsWithCommand(messages[0]!.text))
      throw new ActionError(
        errorCode.notAllowed,
        "Only the person can ask for this, in their last message. Tell them in the chat which rule you would write, and change it when they say yes",
      );
    return messages.filter(({ text }) => !startsWithCommand(text));
  }

  /** Writes the rules, the change and the line about it together, and gives the new rules. */
  make(
    { id: mission }: StoredMission,
    session: string,
    asked: string,
    edits: readonly RuleEdit[],
  ): string {
    const { db, store, sessions, clock } = this.#options;
    const asking = this.#asking(session).filter(({ text, quotes }) =>
      asksWith(asked, text, quotes),
    );
    if (!asking.length)
      throw invalid(
        "The words in asked are not the person's own in their last message. Quoted text, code and the question of a card do not count",
      );
    const changed = db.prepare("SELECT 1 FROM mission_rule_changes WHERE mission=? AND message=?");
    const message = asking.find(({ id }) => !changed.get(mission, id));
    if (!message)
      throw new ActionError(
        errorCode.notAllowed,
        "This message has already changed the rules. For another change the person has to write again",
      );
    const before = store.get(mission).rules;
    const after = editedRules(before, edits);
    const change = newId();
    const item = newId();
    const { added, removed } = changedLines(before, after);
    const line: Notice = {
      kind: "notice",
      text: rulesChangedText,
      rules: { change, added: shown(added), removed: shown(removed), undone: false },
    };
    sessions.addNoticeWith(session, item, line, () => {
      store.save({ ...store.get(mission), rules: after });
      db.prepare(
        `INSERT INTO mission_rule_changes
          (mission,id,session,item,message,asked,old_rules,new_rules,at) VALUES (?,?,?,?,?,?,?,?,?)`,
      ).run(mission, change, session, item, message.id, asked, before, after, clock.now());
    });
    return after;
  }

  #find(mission: string, change: string) {
    const row = this.#options.db
      .prepare("SELECT * FROM mission_rule_changes WHERE mission=? AND id=?")
      .get(mission, change);
    if (!row) throw new MethodError(errorCode.notFound, "There is no such change of the rules.");
    return row;
  }

  check(mission: string, change: string): void {
    this.#find(mission, change);
  }

  /** Whether the rules are others now. A line that says something else than the change is set right. */
  undo({ id: mission, rules }: StoredMission, change: string): boolean {
    const { db, store, sessions, clock } = this.#options;
    const row = this.#find(mission, change);
    const [session, item] = [String(row.session), String(row.item)];
    if (row.undone_at !== null) {
      sessions.rewriteNoticeWith(session, item, undone);
      return false;
    }
    const next = withoutChange(rules, {
      before: String(row.old_rules),
      after: String(row.new_rules),
    });
    if (next === undefined)
      throw new MethodError(
        errorCode.conflict,
        "The rules were changed again since, so this change cannot be undone alone. Change them under Rules.",
      );
    sessions.rewriteNoticeWith(session, item, undone, () => {
      store.save({ ...store.get(mission), rules: next });
      db.prepare("UPDATE mission_rule_changes SET undone_at=? WHERE mission=? AND id=?").run(
        clock.now(),
        mission,
        change,
      );
    });
    return next !== rules;
  }
}
