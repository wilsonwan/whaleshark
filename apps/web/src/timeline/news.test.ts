import { expect, test } from "vite-plus/test";
import type { TimelineItem } from "./model";
import { foldEarlier, groupNews, newsWords } from "./news";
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
