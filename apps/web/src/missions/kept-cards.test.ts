import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  changeKeptCards,
  keptCards,
  keptCardsKey,
  keptCardsPerChat,
  keptChats,
  resetKeptCards,
  type KeptCard,
} from "./kept-cards";

const values = new Map<string, string>();
let isFull = false;

beforeEach(() => {
  values.clear();
  isFull = false;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem(key: string, value: string) {
      if (isFull) throw new Error("There is no room.");
      values.set(key, value);
    },
  });
});
afterEach(() => {
  resetKeptCards();
  vi.unstubAllGlobals();
});

const card = (id: string, fields: Partial<KeptCard> = {}): KeptCard => ({
  kind: "question",
  session: "s1",
  id,
  seq: 4,
  at: 1_000,
  thread: "t1",
  isAway: false,
  ...fields,
});
const ids = (chat: string) => keptCards(chat).map(({ id }) => id);

test("a card is kept, changed and dropped", () => {
  changeKeptCards("local/chat", { keep: [card("a"), card("b")] });
  changeKeptCards("local/chat", { keep: [card("a", { isAway: true })] });
  expect(keptCards("local/chat")).toEqual([card("b"), card("a", { isAway: true })]);
  expect(keptCards("local/other")).toEqual([]);
  changeKeptCards("local/chat", { drop: [card("b")] });
  expect(ids("local/chat")).toEqual(["a"]);
});

test("a card keeps what gave it its place, and one stored without that is whole", () => {
  changeKeptCards("c", { keep: [card("a", { told: 0 }), card("b", { told: 12 }), card("old")] });
  expect(JSON.parse(values.get(keptCardsKey)!).c[2]).toEqual(card("old"));
  expect(keptCards("c").map(({ told }) => told)).toEqual([0, 12, undefined]);
});

test("two sessions can ask under the same id", () => {
  changeKeptCards("c", { keep: [card("a"), card("a", { session: "s2" })] });
  changeKeptCards("c", { drop: [card("a")] });
  expect(keptCards("c")).toEqual([card("a", { session: "s2" })]);
});

test("the cards and chats that changed longest ago go first", () => {
  const all = Array.from({ length: keptCardsPerChat + 1 }, (_, index) => card(`q${index}`));
  changeKeptCards("c0", { keep: all });
  expect(ids("c0")).toHaveLength(keptCardsPerChat);
  expect(ids("c0")).not.toContain("q0");
  changeKeptCards("c0", { keep: [card("q1")] });
  changeKeptCards("c0", { keep: [card("new")] });
  expect(ids("c0")).toContain("q1");
  expect(ids("c0")).not.toContain("q2");

  for (let index = 1; index < keptChats; index++)
    changeKeptCards(`c${index}`, { keep: [card("a")] });
  changeKeptCards("c0", { keep: [card("last")] });
  changeKeptCards("one more", { keep: [card("a")] });
  expect(ids("c1")).toEqual([]);
  expect(ids("c0")).toContain("last");
  expect(ids("c2")).toEqual(["a"]);
});

test.each([
  "{",
  "3",
  "[]",
  '{"c":4}',
  '{"c":[{"id":"a"},null]}',
  `{"c":[${JSON.stringify({ ...card("a"), seq: "4" })}]}`,
])("the broken value %s counts as missing", (value) => {
  values.set(keptCardsKey, value);
  expect(keptCards("c")).toEqual([]);
  changeKeptCards("c", { keep: [card("b")] });
  expect(ids("c")).toEqual(["b"]);
});

test("cards stay while the window is open when storage takes nothing", () => {
  changeKeptCards("c", { keep: [card("a")] });
  isFull = true;
  changeKeptCards("c", { keep: [card("b")] });
  expect(ids("c")).toEqual(["a", "b"]);
  isFull = false;
  changeKeptCards("c", { keep: [card("d")] });
  resetKeptCards();
  expect(ids("c")).toEqual(["a", "b", "d"]);
});

test("a second window loses nothing", () => {
  changeKeptCards("c", { keep: [card("a")] });
  values.set(keptCardsKey, JSON.stringify({ c: [card("a"), card("other")], d: [card("b")] }));
  changeKeptCards("c", { keep: [card("e")] });
  expect(ids("c")).toEqual(["a", "other", "e"]);
  expect(ids("d")).toEqual(["b"]);
});
