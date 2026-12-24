import { weekdays } from "@whaleshark/protocol";

type Day = (typeof weekdays)[number];

/** When something should run, as a person wrote it. What they did not write is missing. */
export interface Reading {
  days?: Day[];
  /** Like "08:30". */
  times?: string[];
  /** The minutes from one run to the next. It comes without days and times. */
  minutes?: number;
  /** Where the words that say it start and end in the text. */
  start: number;
  end: number;
}

interface Token {
  text: string;
  start: number;
  end: number;
}

type DayPart = "morning" | "afternoon" | "evening" | "night";

interface Clock {
  hour: number;
  minute: number;
  half: "am" | "pm" | undefined;
  /** Without minutes, such as "at 8". */
  short: boolean;
}

interface Phrase extends Omit<Reading, "start" | "end"> {
  /** The token after the phrase. */
  next: number;
}

const tokenPattern =
  /[ap]\.m\b\.?|o['’]clock|\d{1,2}[:.]\d{2}(?!\d)|\d+|[\p{L}]+(?:['’]\p{L}+)?|\n|\S/giu;
const readLength = 1000;
const sentenceEnds = new Set([".", "!", "?", "\n"]);
const words = (text: string) => new Set(text.split(" "));

const dayWords: Record<Day, Set<string>> = {
  mon: words("mon monday mondays"),
  tue: words("tue tues tuesday tuesdays"),
  wed: words("wed wednesday wednesdays"),
  thu: words("thu thur thurs thursday thursdays"),
  fri: words("fri friday fridays"),
  sat: words("sat saturday saturdays"),
  sun: words("sun sunday sundays"),
};
const workdays: Day[] = ["mon", "tue", "wed", "thu", "fri"];
const weekend: Day[] = ["sat", "sun"];
const dayParts = words("morning afternoon evening night");
const numbers = new Map(
  Object.entries({
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    six: 6,
    eight: 8,
    ten: 10,
    twelve: 12,
    fifteen: 15,
    twenty: 20,
    thirty: 30,
  }),
);
const minuteWords = words("minutes minute mins min");
const hourWords = words("hours hour hrs hr h");
const and = words("and &");
const rangeWords = words("to - – through thru until till");
const commands = words("run do start repeat");
const pronouns = words("this it");

/** Words after a time that say more about when than is understood here. */
const furtherWords = words(
  "except excluding but until till from of to through thru between starting beginning before after " +
    "around in on at or every each daily weekly monthly hourly yearly tomorrow today tonight " +
    "yesterday if unless when while during for only once twice not next last this am pm utc gmt " +
    "cet cest est edt cst cdt mst mdt pst pdt bst ist",
);
const pauses = words(", : ; - – —");
/** Words in a sentence after which a time at its end may belong to something else. */
const otherSubjects = words(
  "that which whether if unless why who whose where when because since while how not never don't don’t",
);
/** Words right before a time that then belongs to something else. */
const otherVerbs = words(
  "of for per run runs running ran scheduled start starts starting started happen happens fail " +
    "fails failing failed sent triggered is are was were be been",
);

class Tokens {
  readonly #list: readonly Token[];

  constructor(list: readonly Token[]) {
    this.#list = list;
  }

  at(index: number) {
    return this.#list[index]?.text ?? "\n";
  }

  /** The first index after `from` that a sentence cannot contain. */
  sentenceEnd(from: number) {
    let index = from;
    while (index < this.#list.length && !sentenceEnds.has(this.at(index))) index++;
    return index;
  }
}

function dayOf(word: string) {
  return weekdays.find((day) => dayWords[day].has(word));
}

/** A list or a range of days, such as "Monday, Wednesday and Friday" or "Mon-Fri". */
function readDayList(tokens: Tokens, from: number) {
  const first = dayOf(tokens.at(from));
  if (!first) return;
  const last = rangeWords.has(tokens.at(from + 1)) ? dayOf(tokens.at(from + 2)) : undefined;
  if (last) {
    const start = weekdays.indexOf(first);
    const count = ((weekdays.indexOf(last) - start + 7) % 7) + 1;
    const days = Array.from({ length: count }, (_, i) => weekdays[(start + i) % 7]!);
    return { days, repeats: true, next: from + 3 };
  }
  const days = [first];
  let repeats = tokens.at(from).endsWith("days");
  let next = from + 1;
  for (;;) {
    let after = next;
    if (tokens.at(after) === ",") after++;
    if (and.has(tokens.at(after))) after++;
    const day = after > next ? dayOf(tokens.at(after)) : undefined;
    if (!day) return { days, repeats, next };
    days.push(day);
    repeats ||= tokens.at(after).endsWith("days");
    next = after + 1;
  }
}

function readDays(
  tokens: Tokens,
  from: number,
): { days: readonly Day[]; part?: DayPart; next: number } | undefined {
  let at = from;
  if (tokens.at(at) === "on") at++;
  const word = tokens.at(at);
  if (word === "daily" || word === "everyday") return { days: weekdays, next: at + 1 };
  if (word === "weekdays" || word === "workdays") return { days: workdays, next: at + 1 };
  if (word === "weekends") return { days: weekend, next: at + 1 };
  if ((word === "working" || word === "week") && tokens.at(at + 1) === "days")
    return { days: workdays, next: at + 2 };
  let every = word === "every" || word === "each";
  if (every) at++;
  const unit = tokens.at(at);
  if (word === "weekly" || (every && unit === "week")) {
    if (tokens.at(at + 1) !== "on") return;
    every = true;
    at += 2;
  } else if (every) {
    if (unit === "day") return { days: weekdays, next: at + 1 };
    if (unit === "weekday" || unit === "workday") return { days: workdays, next: at + 1 };
    if ((unit === "working" || unit === "week") && tokens.at(at + 1) === "day")
      return { days: workdays, next: at + 2 };
    if (unit === "weekend") return { days: weekend, next: at + 1 };
    if (dayParts.has(unit)) return { days: weekdays, part: unit as DayPart, next: at + 1 };
  }
  const list = readDayList(tokens, at);
  if (!list || !(every || list.repeats)) return;
  const part = tokens.at(list.next);
  return dayParts.has(part)
    ? { days: list.days, part: part as DayPart, next: list.next + 1 }
    : { days: list.days, next: list.next };
}

function readClock(tokens: Tokens, from: number): { clock: Clock; next: number } | undefined {
  const word = tokens.at(from);
  const exact = (hour: number) => ({
    clock: { hour, minute: 0, half: undefined, short: false },
    next: from + 1,
  });
  if (word === "noon" || word === "midday") return exact(12);
  if (word === "midnight") return exact(0);
  const [, hour, minute] = /^(\d{1,2})(?:[:.](\d{2}))?$/.exec(word) ?? [];
  if (!hour) return;
  const after = tokens.at(from + 1).replaceAll(".", "");
  const half = after === "am" || after === "pm" ? after : undefined;
  const named = half || /^o['’]clock$/.test(after);
  return {
    clock: { hour: Number(hour), minute: Number(minute ?? 0), half, short: !minute },
    next: from + (named ? 2 : 1),
  };
}

function readClocks(tokens: Tokens, from: number, afterDays: boolean) {
  const said = tokens.at(from) === "at" || tokens.at(from) === "@";
  const first = readClock(tokens, from + (said ? 1 : 0));
  if (!first || !(said || (afterDays && (!first.clock.short || first.clock.half)))) return;
  const clocks = [first.clock];
  let { next } = first;
  for (;;) {
    let after = next;
    if (tokens.at(after) === ",") after++;
    if (and.has(tokens.at(after))) after++;
    if (after > next && tokens.at(after) === "at") after++;
    const more = after > next ? readClock(tokens, after) : undefined;
    if (!more || (more.clock.short && !more.clock.half)) break;
    clocks.push(more.clock);
    next = more.next;
  }
  let part: DayPart | undefined;
  if (tokens.at(next) === "at" && tokens.at(next + 1) === "night") {
    part = "night";
    next += 2;
  } else if (
    tokens.at(next) === "in" &&
    tokens.at(next + 1) === "the" &&
    dayParts.has(tokens.at(next + 2))
  ) {
    part = tokens.at(next + 2) as DayPart;
    next += 3;
  }
  return { clocks, part, next };
}

const partHours: Record<DayPart, (hour: number) => number | undefined> = {
  morning: (hour) => (hour < 12 ? hour : undefined),
  afternoon: (hour) =>
    hour >= 12 && hour < 19 ? hour : hour > 0 && hour < 7 ? hour + 12 : undefined,
  evening: (hour) => (hour >= 16 ? hour : hour > 3 && hour < 12 ? hour + 12 : undefined),
  night: (hour) =>
    hour >= 18 || hour < 6 ? hour : hour === 12 ? 0 : hour > 6 && hour < 12 ? hour + 12 : undefined,
};

/** Nothing when it is not certain which half of the day is meant. */
function timeOf({ hour, minute, half, short }: Clock, part: DayPart | undefined) {
  let at: number | undefined;
  if (half) at = hour >= 1 && hour <= 12 ? (hour % 12) + (half === "pm" ? 12 : 0) : undefined;
  else if (part) at = partHours[part](hour);
  else at = short && hour > 0 && hour < 7 ? undefined : hour;
  if (at === undefined || at > 23 || minute > 59) return;
  return [at, minute].map((number) => String(number).padStart(2, "0")).join(":");
}

function readInterval(tokens: Tokens, from: number): Phrase | undefined {
  const word = tokens.at(from);
  if (word === "hourly") return { minutes: 60, next: from + 1 };
  if (word !== "every" && word !== "each") return;
  const next = tokens.at(from + 1);
  if (next === "hour") return { minutes: 60, next: from + 2 };
  if (next === "half") {
    const article = tokens.at(from + 2) === "an" || tokens.at(from + 2) === "a" ? 1 : 0;
    return tokens.at(from + 2 + article) === "hour"
      ? { minutes: 30, next: from + 3 + article }
      : undefined;
  }
  const count = /^\d{1,5}$/.test(next) ? Number(next) : numbers.get(next);
  const unit = tokens.at(from + 2);
  const size = minuteWords.has(unit) ? 1 : hourWords.has(unit) ? 60 : 0;
  const minutes = (count ?? 0) * size;
  return minutes >= 15 && minutes <= 10_080 ? { minutes, next: from + 3 } : undefined;
}

function readDaysAndTimes(tokens: Tokens, from: number): Phrase | undefined {
  let days = readDays(tokens, from);
  let at = days?.next ?? from;
  if (days && tokens.at(at) === "," && tokens.at(at + 1) === "at") at++;
  const clocks = readClocks(tokens, at, !!days);
  if (clocks) at = clocks.next;
  else if (days) at = days.next;
  if (!days) {
    days = readDays(tokens, at);
    if (days) at = days.next;
  }
  if (!days && !clocks) return;
  if (days?.part && clocks?.part && days.part !== clocks.part) return;
  const part = clocks?.part ?? days?.part;
  if (!clocks && part && part !== "morning") return;
  const times = clocks?.clocks.map((clock) => timeOf(clock, part));
  if (times?.includes(undefined)) return;
  return {
    ...(days && { days: weekdays.filter((day) => days.days.includes(day)) }),
    ...(times && { times: [...new Set(times as string[])] }),
    next: at,
  };
}

function startsTime(tokens: Tokens, at: number) {
  const word = tokens.at(at);
  return /^\d/.test(word) || dayOf(word) !== undefined || furtherWords.has(word);
}

/** Whether the words after a phrase leave what it says as it is. */
function complete(tokens: Tokens, next: number) {
  const word = tokens.at(next);
  if (sentenceEnds.has(word)) return true;
  if (pauses.has(word) || word === "and") return !startsTime(tokens, next + 1);
  return /^\p{L}/u.test(word) && !startsTime(tokens, next);
}

function readPhrase(tokens: Tokens, from: number) {
  const phrase = readInterval(tokens, from) ?? readDaysAndTimes(tokens, from);
  return phrase && complete(tokens, phrase.next) ? phrase : undefined;
}

function readStart(tokens: Tokens, from: number) {
  let at = from;
  if (tokens.at(at) === "please") at++;
  if (commands.has(tokens.at(at))) {
    at++;
    if (pronouns.has(tokens.at(at))) at++;
  }
  return readPhrase(tokens, at);
}

function readEnd(tokens: Tokens, from: number, end: number) {
  for (let at = from + 1; at < end; at++) {
    const before = tokens.at(at - 1);
    if (otherSubjects.has(before)) return;
    if (otherVerbs.has(before)) continue;
    const phrase = readPhrase(tokens, at);
    if (phrase?.next === end && (phrase.minutes || (phrase.days && phrase.times)))
      return { phrase, at };
  }
  return;
}

/**
 * Reads when something should run out of a message in English. It answers only when the words can
 * mean one thing, and stand at the start or the end of a sentence. An hour from 1 to 6 without
 * minutes needs a word that says which half of the day it is in. It looks at the whole sentences in
 * the first 1,000 characters.
 */
export function readSentence(text: string): Reading | undefined {
  const list = Array.from(text.slice(0, readLength).matchAll(tokenPattern), (match) => ({
    text: match[0].toLowerCase(),
    start: match.index,
    end: match.index + match[0].length,
  }));
  const tokens = new Tokens(list);
  const found: Reading[] = [];
  for (let from = 0; from < list.length; from++) {
    const end = tokens.sentenceEnd(from);
    if (end === list.length && text.length > readLength) break;
    if (end === from) continue;
    const start = readStart(tokens, from);
    const read = start ? { phrase: start, at: from } : readEnd(tokens, from, end);
    if (read) {
      const { next, ...reading } = read.phrase;
      found.push({ ...reading, start: list[read.at]!.start, end: list[next - 1]!.end });
    }
    from = end;
  }
  const said = ({ days, times, minutes }: Reading) => JSON.stringify([days, times, minutes]);
  return new Set(found.map(said)).size === 1 ? found[0] : undefined;
}

const nameLimit = 60;

/** A name for what `text` asks, from its first sentence and without the words of `reading`. */
export function nameFrom(text: string, reading: Reading | undefined) {
  const rest = reading ? `${text.slice(0, reading.start)}\n${text.slice(reading.end)}` : text;
  const name =
    rest
      .split(/[.!?](?=\s|$)|\n/)
      .map((part) =>
        part
          .replace(/[\p{Cc}\s]+/gu, " ")
          .replace(/^[ ,:;–—-]+|[ ,:;–—-]+$/g, "")
          .replace(/^(?:and|then|please) /i, ""),
      )
      .find(Boolean) ?? "Automation";
  const letters = Array.from(name.replace(/^\p{Ll}/u, (first) => first.toUpperCase()));
  if (letters.length <= nameLimit) return letters.join("");
  const cut = letters.slice(0, nameLimit - 1).join("");
  const space = cut.lastIndexOf(" ");
  return `${space > nameLimit / 2 ? cut.slice(0, space) : cut}…`;
}
