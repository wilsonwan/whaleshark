import { describe, expect, test } from "vite-plus/test";
import type { TimelineItem } from "./model";
import { foldEarlier, groupNews, mayHaveMore, newsWords, threadCount } from "./news";
import { readerRows } from "./reader";
import { groupWork } from "./work";

const day = 24 * 60 * 60 * 1000;
const today = 100 * day;
let seq = 0;
const at = (time: number) => ({ id: `n${++seq}`, seq, rev: seq, time });
const user = (time: number) =>
  ({ ...at(time), kind: "user", text: "Hello" }) as unknown as TimelineItem;
const news = (reported: number, merged = 0, decided = 0, time = today) =>
  ({
    ...at(time),
    kind: "user",
    automatic: "mission",
    news: { reported, merged, decided },
    text: "News",
  }) as unknown as TimelineItem;
const said = (time = today): TimelineItem => ({
  ...at(time),
  kind: "agent",
  author: "Sample agent",
  model: null,
  text: "Text",
  streaming: false,
});
const command = (): TimelineItem => ({
  ...at(today),
  kind: "tool",
  tool: { kind: "command", command: "ls", output: null, exitCode: 0 },
  status: "done",
  duration: null,
});
const thread = (id: string, title = id) => ({ id, session: `session ${title}`, title });
const line = (...titles: string[]) =>
  ({
    ...at(today),
    kind: "threads",
    act: "started",
    threads: titles.map((title) => thread(title)),
  }) as TimelineItem;
const rowsOf = (...items: TimelineItem[]) =>
  groupNews(groupWork(readerRows(items, "Balanced", true)));

test("news and the work about it are one line until the coordinator speaks", () => {
  const rows = rowsOf(said(), news(2, 1), command(), news(1, 1, 1), command(), said(), news(1));
  expect(rows.map(({ kind }) => kind)).toEqual(["entry", "news", "entry", "news"]);
  expect(rows[1]).toMatchObject({ news: { reported: 3, merged: 2, decided: 1 } });
});

test("work that no news began stays as it is", () => {
  expect(rowsOf(user(today), command(), said()).some(({ kind }) => kind === "news")).toBe(false);
});

test("the line counts what there is", () => {
  expect(newsWords({ reported: 3, merged: 2, decided: 1 })).toBe(
    "3 sessions reported · 2 parts merged · 1 decision",
  );
  expect(newsWords({ reported: 0, merged: 0, decided: 0 })).toBe("Update for the coordinator");
});

test("the line counts the threads that reported, when the news names them", () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, index) => thread(`thread ${index}`));
  const told = { reported: 4, merged: 2, decided: 1 };
  expect(newsWords({ ...told, threads: many(3) })).toBe(
    "3 threads reported · 2 parts merged · 1 decision",
  );
  expect(newsWords({ ...told, threads: [] })).toBe(
    "4 sessions reported · 2 parts merged · 1 decision",
  );
  const [row] = rowsOf({
    ...news(20),
    news: { reported: 20, merged: 0, decided: 0, threads: many(20) },
  } as unknown as TimelineItem);
  if (row?.kind !== "news") throw new Error("No news");
  expect(newsWords(row.news, mayHaveMore(row))).toBe("20 or more threads reported");
  expect(threadCount(1)).toBe("1 thread");
});

test("the days before fold away, without counting news as messages", () => {
  const yesterday = today - day / 2;
  const items = [user(yesterday), said(yesterday), news(1, 0, 0, yesterday), said()];
  expect(foldEarlier(items, today, false)).toEqual({
    from: 3,
    words: "Yesterday and before · 2 messages",
  });
  expect(foldEarlier(items, today, true)?.words).toBe("Yesterday and before");
  expect(foldEarlier(items.slice(3), today, false)).toBeNull();
});

test("when nothing happened today, the last thing the person wrote stays", () => {
  const past = today - 3 * day;
  const items = [user(past), said(past), user(past), said(past)];
  expect(foldEarlier(items, today, false)).toMatchObject({
    from: 2,
    words: "Earlier days · 2 messages",
  });
});

describe("a conversation that goes over midnight", () => {
  const minute = 60 * 1000;
  const evening = [user(today - 300 * minute), said(today - 299 * minute)];
  const question = [user(today - 10 * minute), said(today - 9 * minute)];

  test.each([
    ["news comes", [news(1, 0, 0, today + 10 * minute)]],
    ["the person writes again", [user(today + 5 * minute), said(today + 6 * minute)]],
  ])("keeps the last question of the person and its answer when %s", (_, after) => {
    const items = [...evening, ...question, ...after];
    expect(foldEarlier(items, today, false)).toMatchObject({
      from: 2,
      words: "Yesterday and before · 2 messages",
    });
    expect(foldEarlier(items.slice(2), today, false)).toBeNull();
  });

  test("folds away when it goes on after a pause", () => {
    const items = [...evening, ...question, said(today + 51 * minute)];
    expect(foldEarlier(items, today, false)?.from).toBe(4);
  });

  test("folds away when the person wrote nothing in it", () => {
    const items = [said(today - 5 * minute), said(today + 5 * minute)];
    expect(foldEarlier(items, today, false)?.from).toBe(1);
  });
});

test("a line about a thread stands alone between steps and inside a run of news", () => {
  const steps = rowsOf(command(), command(), line("Basket"), command(), command());
  expect(steps.map(({ kind }) => kind)).toEqual(["work", "entry", "work"]);
  const run = rowsOf(news(1), command(), line("Basket"), news(2), command());
  expect(run.map(({ kind }) => kind)).toEqual(["news", "entry", "news"]);
  expect(run[0]).toMatchObject({ news: { reported: 1 } });
  expect(run[2]).toMatchObject({ news: { reported: 2 } });
});

test("every reader mode shows the line about a thread", () => {
  for (const mode of ["Minimal", "Balanced", "Full"] as const)
    expect(readerRows([line("Basket")], mode, true)).toHaveLength(1);
});

test("added-up news has each thread once, as the latest one calls it", () => {
  const told = (...threads: ReturnType<typeof thread>[]) => {
    const item = news(1) as { news: object };
    return { ...item, news: { ...item.news, threads } } as unknown as TimelineItem;
  };
  const [row] = rowsOf(
    told(thread("a"), thread("b")),
    news(1),
    told(thread("c"), thread("a", "later")),
  );
  expect(row).toMatchObject({
    news: { reported: 3, threads: [thread("a", "later"), thread("b"), thread("c")] },
  });
  expect(rowsOf(news(1), news(1))[0]).toEqual(
    expect.objectContaining({ news: { reported: 2, merged: 0, decided: 0 } }),
  );
});

test("a line about a thread is no message of the days before", () => {
  const yesterday = today - day / 2;
  const items = [user(yesterday), { ...line("Basket"), time: yesterday }, said()];
  expect(foldEarlier(items, today, false)?.words).toBe("Yesterday and before · 1 message");
});
