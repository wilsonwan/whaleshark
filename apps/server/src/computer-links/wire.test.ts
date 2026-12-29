import { expect, test } from "vite-plus/test";
import { linkVersion, readSaid } from "./wire.ts";

const news = {
  session: "s",
  starter: "c",
  state: "done",
  title: "Build it",
  agent: "test",
  mode: "ask",
  hops: 1,
  at: 5,
  report: "Built",
  starterTurn: { runs: false, ended: { turn: 1, state: "done", report: "Built" } },
};
const read = (more: object) =>
  readSaid(new TextEncoder().encode(JSON.stringify({ is: "news", news: { ...news, ...more } })));

test.each(["open", "draft", "merged", "closed"])(
  "news tells the number and the state of a pull request that is %s, and nothing else of it",
  (state) => {
    expect(read({ pull: { number: 7, state, checks: "passed" }, later: true })).toEqual({
      is: "news",
      news: { ...news, pull: { number: 7, state } },
    });
  },
);

test.each([
  ["no pull request", {}],
  ["a state of a later version", { pull: { number: 7, state: "queued" } }],
  ["a number as words", { pull: { number: "7", state: "open" } }],
  ["no number", { pull: { state: "open" } }],
  ["words", { pull: "7" }],
  ["null", { pull: null }],
])("news with %s is read without it", (_name, more) => {
  const said = read(more);
  expect(said).toEqual({ is: "news", news });
  expect(said?.is === "news" && said.news.pull).toBeUndefined();
});

test("the version of the link is still the one that earlier computers know", () => {
  expect(linkVersion).toBe(3);
});
