import { randomUUID } from "node:crypto";
import { test, expect } from "vite-plus/test";
import { memoryDatabase } from "./test-connection.ts";
import { SessionStore } from "./session-store.ts";
import { comparisons } from "./model-comparisons.ts";
import { MethodError } from "./method-error.ts";
import { Underway } from "./underway.ts";

test("concurrent retries and reconnects share ordered results even after an individual failure", async () => {
  const db = memoryDatabase();
  const store = new SessionStore(db);
  const request = {
    project: "p",
    key: randomUUID(),
    text: "Try",
    choices: ["a", "b", "c"].map((model) => ({ agent: "fake", model })),
    base: { kind: "current" as const },
  };
  const underway = new Underway();
  const busy: boolean[] = [];
  let resolves = 0;
  const started: string[] = [],
    sent: string[] = [];
  const open = () =>
    comparisons(store.db, {
      async resolve() {
        busy.push(underway.busy);
        resolves++;
        return "first";
      },
      async start({ comparison, model }) {
        busy.push(underway.busy);
        started.push(comparison.commit);
        if (model === "b") throw new MethodError("failed", "unavailable");
        return { session: { id: model! } };
      },
      send({ session, text }) {
        sent.push(session + text);
        if (session === "c") throw new MethodError("failed", "paused");
      },
    });
  try {
    const handlers = underway.count({ "sessions.startComparison": open() });
    const compare = handlers["sessions.startComparison"];
    const [first, next] = await Promise.all([compare(request), compare(request)]);
    expect(busy).toEqual([true, true, true, true]);
    expect(underway.busy).toBe(false);
    expect(first.results.map((r) => r.state)).toEqual(["started", "not-started", "not-sent"]);
    expect(next).toEqual(first);
    expect(await open()(request)).toEqual(first);
    expect(resolves).toBe(1);
    expect(started).toEqual(["first", "first", "first"]);
    expect(sent).toEqual(["aTry", "cTry"]);
    await expect(compare({ ...request, text: "changed" })).rejects.toThrow("another task");
    expect(underway.busy).toBe(false);
  } finally {
    db.close();
  }
});
