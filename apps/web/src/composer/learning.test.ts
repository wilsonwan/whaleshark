import { createMockDictationSource } from "../dictation/mock-source";
import { ok } from "../sessions/project-actions";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { corrections, editSpans, moveSpans } from "./spans";
import {
  countFixes,
  dismissOffer,
  forgetCorrections,
  nextOffer,
  learn,
  subscribeOffers,
  updateOffer,
} from "./learning";

const target = { machine: "local", project: "one", session: "a" };
const fix = { heard: "well shark", fixed: "Whaleshark" };
const offer = () => nextOffer("local", "a");
const count = (index: number) =>
  countFixes(target, [{ heard: "word" + index, fixed: "Word" + index }], [], []);
afterEach(() => {
  forgetCorrections();
  vi.useRealTimers();
});

test("ordinary edits move later spans and discard ambiguous boundaries", () => {
  const spans = [
    { start: 1, end: 5, original: "were" },
    { start: 6, end: 10, original: "blue" },
  ];
  expect(editSpans(spans, " were blue", "we were blue")).toEqual([
    { ...spans[0], start: 3, end: 7 },
    { ...spans[1], start: 8, end: 12 },
  ]);
  expect(editSpans(spans, " were blue", " where blue")).toEqual([
    { ...spans[0], end: 6 },
    { ...spans[1], start: 7, end: 11 },
  ]);
  expect(editSpans(spans, " were blue", "  blue")).toEqual([{ ...spans[1], start: 2, end: 6 }]);
  expect(editSpans(spans, " were blue", " fish blue")[0]).toEqual(spans[0]);
  expect(editSpans(spans, " were blue", " bad")).toEqual([]);
  expect(editSpans(spans, " were blue", "different blue")).toEqual([
    { ...spans[1], start: 10, end: 14 },
  ]);
});

test("fixing the edge of a word keeps it in the span, appending typed words does not", () => {
  const spans = [{ start: 0, end: 5, original: "ytest" }];
  const prefix = editSpans(spans, "ytest", "pytest");
  const suffix = editSpans(prefix, "pytest", "pytests");
  expect(corrections("pytests", suffix)).toEqual([{ heard: "ytest", fixed: "pytests" }]);
  expect(editSpans(suffix, "pytests", "pytests outside")).toEqual(suffix);
});

function compare(original: string, text: string) {
  return corrections(text, [{ original, start: 0, end: text.length }]);
}
test.each([
  ["pie test and pie test", "pytest and pytest", 2],
  ["well shark", "Whaleshark", 1],
  ["Github", "GitHub", 1],
  ["one TWO three", "One two Three", 1],
  ["ab3", "AB3", 0],
  ["ab3c", "AB3C", 1],
  ["good", "great", 0],
  ["abcd", "abef", 1],
  ["abcd", "aefg", 0],
  ["one two three four", "One Two Three Four", 0],
  ["onetwothreefour", "one two three four", 0],
  ["one two three four", "onetwothreefour", 0],
  ["pytest now", "pytest", 0],
  ["pytest", "pytest now", 0],
  ["one  two", "one two", 0],
  ["ab-cd", "ab_cd", 1],
  ["Hello", "hello\nthere", 0],
  ["a".repeat(65), "A".repeat(64), 0],
  ["a".repeat(64), "A".repeat(65), 0],
  ["a".repeat(64), "A".repeat(64), 1],
  ["Github", "GitHub" + " ".repeat(3994), 1],
  ["Github", "GitHub" + " ".repeat(3995), 0],
] as const)("compare %s with %s", (before, after, n) =>
  expect(compare(before, after)).toHaveLength(n),
);
test("use code points for the message limit and inspect only the span", () => {
  const text = "GitHub" + "🐋".repeat(99994);
  const spans = [{ start: 0, end: 6, original: "Github" }];
  expect(corrections(text, spans)).toHaveLength(1);
  expect(corrections(text + "a", spans)).toEqual([]);
  expect(corrections("GitHub", [])).toEqual([]);
});

test("the second project owns the offer and later fixes only refresh its expiry", () => {
  countFixes(target, [fix], [], []);
  countFixes({ ...target, machine: "other" }, [fix], [], []);
  expect(offer()).toBeUndefined();
  const second = { ...target, session: "b", project: "two" };
  countFixes(
    second,
    [{ ...fix, heard: "Well Shark" }],
    [],
    [{ id: "1", term: fix.fixed, updated: 1, heardAs: [] }],
  );
  countFixes(target, [fix], [], []);
  expect(offer()).toBeUndefined();
  expect(nextOffer("local", "b")).toMatchObject({ ...second, preferProject: true });
  forgetCorrections("local");
  expect(nextOffer("local", "b")).toBeUndefined();
  countFixes({ ...target, machine: "other" }, [fix], [], []);
  expect(nextOffer("other", "a")).toBeDefined();
});
test("undoing a term or retyping an existing alias never earns an offer", () => {
  const entry = { id: "x", term: "Well Shark", heardAs: [], updated: 0 };
  countFixes(target, [fix, fix], [entry], []);
  countFixes(target, [fix, fix], [], [{ ...entry, term: "Whaleshark", heardAs: ["Well Shark"] }]);
  expect(offer()).toBeUndefined();
  countFixes(target, [fix, { ...fix, fixed: "whaleshark" }], [], []);
  expect(offer()).toBeUndefined();
});
test("the 101st pair drops the least recent, including pending offers", () => {
  for (let i = 0; i < 100; i++) count(i);
  count(0);
  count(100);
  count(1);
  expect(offer()?.fixed).toBe("Word0");
  dismissOffer(offer()!);
  expect(offer()).toBeUndefined();
  count(1);
  expect(offer()?.fixed).toBe("Word1");
  for (let i = 101; i <= 200; i++) count(i);
  expect(offer()).toBeUndefined();
});
test("pairs and offers expire individually exactly a day after last use", () => {
  vi.useFakeTimers();
  const day = 86400000;
  count(0);
  count(1);
  count(1);
  vi.advanceTimersByTime(1);
  count(2);
  count(2);
  vi.advanceTimersByTime(day - 2);
  expect(offer()?.fixed).toBe("Word1");
  vi.advanceTimersByTime(1);
  count(0);
  expect(offer()?.fixed).toBe("Word2");
  vi.advanceTimersByTime(1);
  expect(offer()).toBeUndefined();
});

test("deleting a repeated suffix stops at the matched prefix", () => {
  expect(compare("one two three one two", "one two")).toEqual([]);
  expect(compare("one two", "one two three one two")).toEqual([]);
});

test("canonical equivalents never create a correction", () => {
  expect(compare("Café", "Cafe\u0301")).toEqual([]);
  expect(compare("Cafe\u0301", "Café")).toEqual([]);
  expect(compare("Cafe\u0301", "CAFÉ")).toEqual([{ heard: "Café", fixed: "CAFÉ" }]);
});

test("the exact typed spelling distinguishes pairs even when whitespace normalizes alike", () => {
  for (const fixed of ["well shark", "well  shark"])
    countFixes(target, compare("wellshark", fixed), [], []);
  expect(offer()).toBeUndefined();
  countFixes(target, compare("wellshark", "well  shark"), [], []);
  expect(offer()?.fixed).toBe("well  shark");
});

function slowReads() {
  const source = createMockDictationSource({ ticker: () => () => {} });
  const stops = vi.fn();
  const replies: (() => void)[] = [];
  const read = vi.spyOn(source, "wordList").mockImplementation((project) => {
    let ready = false;
    return {
      subscribe(listener) {
        replies.push(() => {
          ready = true;
          listener();
        });
        return stops;
      },
      snapshot: () => (ready ? ok({ project, terms: [], limit: 500 as const }) : null),
      refresh: vi.fn(),
    };
  });
  async function finish(n = 0) {
    for (const reply of replies.splice(n, 2)) reply();
    await vi.advanceTimersByTimeAsync(0);
  }
  return { source, read, finish, stops };
}

test("slow list reads do not extend the first fix's lifetime", async () => {
  vi.useFakeTimers();
  const { source, finish } = slowReads();
  learn(source, target, [fix], () => true);
  vi.advanceTimersByTime(5000);
  await finish();
  vi.advanceTimersByTime(86400000 - 4000);
  learn(source, target, [fix], () => true);
  await finish();
  expect(offer()).toBeUndefined();
});

test("an offer expires a day from Send even when both lists are slow", async () => {
  vi.useFakeTimers();
  const { source, finish } = slowReads();
  learn(source, target, [fix, fix], () => true);
  vi.advanceTimersByTime(5000);
  await finish();
  expect(offer()).toBeDefined();
  vi.advanceTimersByTime(86400000 - 5000);
  expect(offer()).toBeUndefined();
});

test("edits touching either boundary leave the adjacent span intact", () => {
  const span = { start: 3, end: 7, original: "blue" };
  expect(moveSpans([span], 7, 8, 4, true)).toEqual([span]);
  expect(moveSpans([span], 1, 3, 3, true)).toEqual([{ ...span, start: 4, end: 8 }]);
  expect(moveSpans([span], 3, 7, 3, true)).toEqual([{ ...span, end: 6 }]);
  expect(moveSpans([span], 3, 7, 0, true)).toEqual([]);
  expect(moveSpans([span], 2, 4, 1, true)).toEqual([]);
  expect(moveSpans([span], 6, 8, 1, true)).toEqual([]);
  expect(moveSpans([span], 4, 5, 1, false)).toEqual([]);
});

test("empty and unchanged drafts retain their spans without comparing words", () => {
  const empty: never[] = [];
  const spans = [{ start: 0, end: 4, original: "blue" }];
  expect(editSpans(empty, "", "typed")).toBe(empty);
  expect(editSpans(spans, "blue", "blue")).toBe(spans);
  expect(editSpans(spans, "blue", "")).toEqual([]);
  expect(corrections("blue", spans)).toEqual([]);
  expect(corrections("", empty)).toEqual([]);
  expect(compare("", "blue")).toEqual([]);
  expect(compare("blue", "")).toEqual([]);
});

test("edge insertions extend words only beside a letter or digit", () => {
  const text = ".123.";
  const spans = [{ start: 0, end: 5, original: text }];
  expect(editSpans(spans, text, text + "z")).toEqual(spans);
  expect(editSpans(spans, text, "z" + text)).toEqual([{ ...spans[0], start: 1, end: 6 }]);
  const digits = [{ start: 1, end: 4, original: "123" }];
  expect(editSpans(digits, text, ".a123.")).toEqual([{ ...digits[0], end: 5 }]);
  expect(editSpans(digits, text, ".1234.")).toEqual([{ ...digits[0], end: 5 }]);
  expect(editSpans(digits, text, ".123 X.")).toEqual(digits);
  expect(editSpans(digits, text, ".123,.")).toEqual(digits);
  expect(editSpans(digits, text, "x.123.")).toEqual([{ ...digits[0], start: 2, end: 5 }]);
});

test("ambiguous deletions keep unrelated spans and changes wholly within a span", () => {
  const spans = [
    { start: 0, end: 3, original: "red" },
    { start: 4, end: 8, original: "blue" },
    { start: 14, end: 17, original: "end" },
  ];
  expect(editSpans(spans, "red blue blue end", "red blue end")).toEqual([
    spans[0],
    { ...spans[2], start: 9, end: 12 },
  ]);
  expect(editSpans([{ start: 0, end: 6, original: "sharrk" }], "sharrk", "shark")).toEqual([
    { start: 0, end: 5, original: "sharrk" },
  ]);
});

test("alignment keeps only replacements between matching words", () => {
  expect(compare("keep well shark end", "keep Whaleshark end")).toEqual([fix]);
  expect(compare("first two three last", "first two three last")).toEqual([]);
  expect(compare("first two three last", "first last")).toEqual([]);
  expect(compare("first last", "first two three last")).toEqual([]);
  expect(compare("red blue pie test", "red extra blue pytest")).toEqual([
    { heard: "pie test", fixed: "pytest" },
  ]);
  expect(compare("red extra blue pie test", "red blue pytest")).toEqual([
    { heard: "pie test", fixed: "pytest" },
  ]);
  expect(compare("test eat test", "eat")).toEqual([]);
  expect(compare("one two three", "one three four")).toEqual([]);
  expect(compare("one two three", "zero one two")).toEqual([]);
  expect(compare("pie test and well shark", "pytest and Whaleshark")).toEqual([
    { heard: "pie test", fixed: "pytest" },
    fix,
  ]);
});

test("joining marks do not inflate distance and normalizing alone is never a fix", () => {
  expect(compare("a-b-c-d", "abef")).toEqual([{ heard: "a-b-c-d", fixed: "abef" }]);
  expect(compare("a.b_c/d", "abef")).toEqual([{ heard: "a.b_c/d", fixed: "abef" }]);
  expect(compare("pie  test", "pie test")).toEqual([]);
  expect(compare("keep Cafè now", "keep Cafe\u0301 now")).toEqual([
    { heard: "Cafè", fixed: "Cafe\u0301" },
  ]);
  expect(compare("Café before Cafè at end", "Cafe\u0301 before Cafe\u0301 at end")).toEqual([
    { heard: "Cafè", fixed: "Cafe\u0301" },
  ]);
  expect(compare("Cafe\u0301 café", "Café cafe\u0301")).toEqual([]);
});

test("only the earliest expiry has a timer and unsubscribed views stay silent", () => {
  vi.useFakeTimers();
  const listener = vi.fn();
  const stop = subscribeOffers(listener);
  count(1);
  count(1);
  expect(listener).toHaveBeenCalledTimes(2);
  stop();
  vi.advanceTimersByTime(1000);
  count(2);
  count(2);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(86400000 - 1000);
  expect(offer()?.fixed).toBe("Word2");
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(1000);
  expect(vi.getTimerCount()).toBe(0);
  expect(listener).toHaveBeenCalledTimes(2);
});

test("matching session ids on separate machines do not share offers and reset clears all", () => {
  countFixes(target, [fix, fix], [], []);
  expect(nextOffer("other", "a")).toBeUndefined();
  countFixes({ ...target, machine: "other" }, [fix, fix], [], []);
  expect(nextOffer("other", "a")?.machine).toBe("other");
  forgetCorrections();
  expect(offer()).toBeUndefined();
  expect(nextOffer("other", "a")).toBeUndefined();
});

test("refreshing an older offer does not put a newer one first", () => {
  count(1);
  count(1);
  count(2);
  count(2);
  count(1);
  expect(offer()?.fixed).toBe("Word1");
  dismissOffer(offer()!);
  expect(offer()?.fixed).toBe("Word2");
});

test("a stale save cannot update or dismiss its replacement", () => {
  count(1);
  count(1);
  const old = offer()!;
  const current = updateOffer(old, { pending: true });
  expect(current?.pending).toBe(true);
  expect(updateOffer(old, { failure: "late" })).toBeUndefined();
  expect(offer()).toBe(current);
  dismissOffer(old);
  expect(offer()).toBe(current);
  dismissOffer(current!);
  count(1);
  count(1);
  dismissOffer(current!);
  expect(offer()?.order).not.toBe(current?.order);
  expect(offer()?.fixed).toBe("Word1");
});

test("heard ignores case, fixed preserves case and lookup uses normalized list spelling", () => {
  countFixes(target, [fix, { ...fix, heard: "WELL SHARK" }], [], []);
  expect(offer()?.heard).toBe("WELL SHARK");
  forgetCorrections();
  const space = { heard: "wellshark", fixed: "well  shark" };
  countFixes(
    target,
    [space, space],
    [],
    [{ id: "1", term: "Well Shark", heardAs: ["WELLSHARK"], updated: 1 }],
  );
  expect(offer()).toBeUndefined();
  countFixes(
    target,
    [space, space],
    [],
    [{ id: "1", term: "Well Shark", heardAs: [], updated: 1 }],
  );
  expect(offer()?.preferProject).toBe(true);
});

test("expiry is checked before counting even when the timer has not fired", () => {
  vi.useFakeTimers();
  count(3);
  vi.setSystemTime(Date.now() + 86400000);
  count(3);
  expect(offer()).toBeUndefined();
  count(3);
  expect(offer()?.fixed).toBe("Word3");
});

test("a send with no fixes or a missing draft never requests a list", () => {
  const { source, read } = slowReads();
  learn(source, target, [], () => true);
  learn(source, target, [fix], () => false);
  expect(read).not.toHaveBeenCalled();
});

test("list replies may arrive in reverse order but the second send owns the offer", async () => {
  vi.useFakeTimers();
  const { source, finish, stops } = slowReads();
  learn(source, target, [fix], () => true);
  learn(source, { ...target, session: "b", project: "two" }, [fix], () => true);
  await finish(2);
  expect(stops).toHaveBeenCalledTimes(2);
  expect(nextOffer("local", "b")).toBeUndefined();
  await finish();
  expect(stops).toHaveBeenCalledTimes(4);
  expect(nextOffer("local", "b")?.project).toBe("two");
  expect(offer()).toBeUndefined();
});

test("a retired draft or a reply a day late cannot create an offer", async () => {
  vi.useFakeTimers();
  const { source, finish } = slowReads();
  let current = true;
  learn(source, target, [fix, fix], () => current);
  current = false;
  await finish();
  expect(offer()).toBeUndefined();
  count(1);
  count(1);
  learn(source, target, [fix, fix], () => true);
  vi.advanceTimersByTime(86400000);
  await finish();
  expect(offer()).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

test("a late machine read cannot displace newer pairs or delay expiry", () => {
  vi.useFakeTimers({ now: 1000 });
  for (let i = 0; i < 100; i++) count(i);
  countFixes({ ...target, machine: "other" }, [fix], [], [], 500);
  count(0);
  expect(offer()?.fixed).toBe("Word0");
  countFixes({ ...target, machine: "other" }, [fix], [], []);
  expect(nextOffer("other", "a")).toBeUndefined();
  forgetCorrections();
  count(1);
  count(1);
  countFixes({ ...target, machine: "other" }, [fix, fix], [], [], 500);
  vi.advanceTimersByTime(86400000 - 500);
  expect(nextOffer("other", "a")).toBeUndefined();
  expect(offer()?.fixed).toBe("Word1");
});
