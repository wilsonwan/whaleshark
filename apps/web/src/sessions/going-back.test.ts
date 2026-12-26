import { goingBackFeature } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { connectedState, fakeServer, liveSource, result } from "../test/server";
import { ok } from "./project-actions";
import { createServerSource } from "./server-source";

function connected(features: string[]) {
  const fake = fakeServer();
  const source = createServerSource(fake.server);
  fake.setState(connectedState(1, undefined, features));
  fake.requests.length = 0;
  return { fake, source, asked: () => fake.requests.map((it) => [it.method, it.params]) };
}

test("an older server is not asked what can be done with a message", async () => {
  const { source, asked } = connected([]);
  expect(await source.sessionPoints("s1")).toEqual(ok([]));
  expect(asked()).toEqual([]);
});

test("each call reaches the server, and tells the files that would be lost", async () => {
  const { fake, source, asked } = connected([goingBackFeature]);
  const back = source.goBack("s1", "m1");
  void source.sessionPoints("s1");
  void source.goBack("s1", "m1", { confirmed: "t" });
  void source.undoGoBack("s1", { keepFiles: true });
  void source.copySession("s1", "m1");
  void source.send("s1", "Why?", "start", ["f1"], true, "k1", "m1");
  expect(asked()).toEqual([
    ["sessions.goBack", { session: "s1", item: "m1" }],
    ["sessions.points", { session: "s1" }],
    ["sessions.goBack", { session: "s1", item: "m1", confirmed: "t" }],
    ["sessions.undoGoBack", { session: "s1", keepFiles: true }],
    ["sessions.copy", { session: "s1", item: "m1" }],
    [
      "sessions.send",
      {
        session: "s1",
        text: "Why?",
        attachments: ["f1"],
        again: true,
        key: "k1",
        replaces: "m1",
      },
    ],
  ]);
  const lost = { paths: ["notes.md"], more: 0, token: "t" };
  fake.reply(result({ lost }));
  expect(await back).toEqual(ok(lost));
});

test("starting anew needs the server feature and sends the summary choice", async () => {
  const old = connected([]);
  expect((await old.source.switchAgent("s1", "fake", false)).ok).toBe(false);
  expect(old.asked()).toEqual([]);
  const { source, asked } = connected(["start-anew"]);
  void source.switchAgent("s1", "fake", true);
  expect(asked()).toEqual([
    ["sessions.switchAgent", { session: "s1", agent: "fake", giveSummary: true }],
  ]);
});

test("a guarded replacement sends the last seen position", async () => {
  const { source, asked } = connected([goingBackFeature, "guarded-edits"]);
  void source.send("s1", "Why?", "start", [], undefined, undefined, "m1", undefined, 12);
  expect(asked()).toEqual([
    ["sessions.send", { session: "s1", text: "Why?", replaces: "m1", replaceThrough: 12 }],
  ]);
});

test("after going back a replacement stops at the last visible item before Undo", async () => {
  const { fake, source } = await liveSource();
  const stop = source.subscribeTimeline("s1", { item: vi.fn(), reload: vi.fn() });
  fake.replyTo(
    "timeline.subscribe",
    result({
      epoch: "e1",
      seq: 8,
      reset: true,
      older: false,
      items: [{ id: "m1", seq: 1, rev: 1, time: 1, kind: "user", text: "One" }],
    }),
  );
  await vi.waitFor(() => expect(source.timelinePosition("s1")).toBe(8));
  expect(source.timelinePosition("s1", "visible")).toBe(1);
  stop();
});
