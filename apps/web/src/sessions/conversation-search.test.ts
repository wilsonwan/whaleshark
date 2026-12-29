import { conversationSearchFeature, missionConversationSearchFeature } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { connectedState, fakeServer, result, sessionEntity } from "../test/server";
import { searchParts, type InsideAnswer } from "./conversation-search";
import type { ArchivePart } from "./merged-archive";
import { createServerSource } from "./server-source";
import { translated } from "./whole-id";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function computer(name: string, features = [conversationSearchFeature]) {
  const server = fakeServer(connectedState(1, "1.0.0", features) as never);
  const source = createServerSource(server.server);
  await settle();
  server.replyTo("directory.subscribe", result({ epoch: name, seq: 1, reset: true, entities: [] }));
  await settle();
  const part: ArchivePart = {
    source,
    name,
    translate: translated(name),
    ready: () => true,
    retired: new AbortController().signal,
  };
  const found = (time: number, complete = true) =>
    server.replyTo(
      "sessions.search",
      result({
        epoch: name,
        complete,
        sessions: [sessionEntity("s1", 2, { archivedAt: 5 })],
        places: [
          { session: "s1", item: "i4", seq: 4, time, line: [{ text: "found", found: true }] },
        ],
      }),
    );
  return { server, source, part, found };
}

test("each computer answers for itself, one that is slow holds up nothing, and an older one is not asked", async () => {
  const fast = await computer("alpha");
  const slow = await computer("bravo");
  const old = await computer("coral", []);
  const answers: InsideAnswer[] = [];
  const query = '"connection lost" “timed out”';
  const stop = searchParts([slow.part, fast.part, old.part])(` ${query} `, (from) =>
    answers.push(from),
  );
  expect(answers.map(({ name, state }) => [name, state])).toEqual([
    ["bravo", "searching"],
    ["alpha", "searching"],
  ]);
  expect(old.server.requests.some(({ method }) => method === "sessions.search")).toBe(false);
  for (const { server } of [fast, slow]) {
    expect(server.requests.find(({ method }) => method === "sessions.search")?.params).toEqual({
      query,
    });
  }
  fast.found(10);
  await settle();
  expect(answers.at(-1)).toMatchObject({
    name: "alpha",
    state: "found",
    places: [{ seq: 4, session: { id: "alpha/s1", archivedAt: 5 } }],
  });
  expect(fast.source.getState()?.sessions.map(({ id }) => id)).toEqual(["s1"]);
  stop();
  slow.found(20);
  await settle();
  expect(answers).toHaveLength(3);
});

test("a computer that cannot answer says so", async () => {
  const { server, part } = await computer("alpha");
  const answers: InsideAnswer[] = [];
  searchParts([part])("words", (from) => answers.push(from));
  server.replyTo("sessions.search", {
    outcome: "error",
    connection: 1,
    code: "failed",
    message: "No",
  } as never);
  await settle();
  expect(answers.at(-1)).toMatchObject({ name: "alpha", state: "failed" });
});

test("an open search picks up older conversations and stops refreshing when complete or closed", async () => {
  const { server, part, found } = await computer("alpha");
  const answers: InsideAnswer[] = [];
  const search = searchParts([part]);
  const incomplete = () =>
    server.replyTo(
      "sessions.search",
      result({
        epoch: "alpha",
        complete: false,
        sessions: [],
        places: [],
      }),
    );
  vi.useFakeTimers();
  try {
    const stop = search("found", (from) => answers.push(from));
    incomplete();
    await vi.advanceTimersByTimeAsync(2500);
    expect(answers.at(-1)).toMatchObject({ complete: false });
    found(10);
    await vi.advanceTimersByTimeAsync(3000);
    expect(answers.at(-1)).toMatchObject({ complete: true, places: [{ seq: 4 }] });
    stop();
    const close = search("other", () => {});
    incomplete();
    await vi.advanceTimersByTimeAsync(0);
    close();
    await vi.advanceTimersByTimeAsync(3000);
    expect(server.requests.filter(({ method }) => method === "sessions.search")).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

test("a timed out refresh keeps visible matches and retries the incomplete search", async () => {
  const { server, part, found } = await computer("alpha");
  const answers: InsideAnswer[] = [];
  vi.useFakeTimers();
  const stop = searchParts([part])("found", (from) => answers.push(from));
  try {
    found(10, false);
    await vi.advanceTimersByTimeAsync(2500);
    server.replyTo("sessions.search", { outcome: "failure", reason: "timeout" });
    await vi.advanceTimersByTimeAsync(2500);
    expect(answers.at(-1)).toMatchObject({ complete: false, places: [{ time: 10 }] });
    found(20);
    await vi.advanceTimersByTimeAsync(0);
    expect(answers.at(-1)).toMatchObject({ complete: true, places: [{ time: 20 }] });
  } finally {
    stop();
    vi.useRealTimers();
  }
});

const mission = "m".repeat(22);
const asked = ({ server }: Awaited<ReturnType<typeof computer>>) =>
  server.requests.filter(({ method }) => method === "sessions.search").map(({ params }) => params);

test("a search in one project asks only its computer, for the project", async () => {
  const features = [conversationSearchFeature, missionConversationSearchFeature];
  const alpha = await computer("alpha", features);
  const bravo = await computer("bravo", features);
  const answers: InsideAnswer[] = [];
  searchParts([alpha.part, bravo.part])("found", (from) => answers.push(from), {
    machine: "bravo",
    mission,
  });
  expect(asked(alpha)).toEqual([]);
  expect(asked(bravo)).toEqual([{ query: "found", mission }]);
  bravo.found(10);
  await settle();
  expect(answers.at(-1)).toMatchObject({ name: "bravo", places: [{ seq: 4 }] });
  expect(answers.at(-1)).not.toHaveProperty("cut");
});

test.each([
  [50, true],
  [3, undefined],
])(
  "an older server is asked for everything, and of %i places those of the project are kept",
  async (count, cut) => {
    const alpha = await computer("alpha");
    const answers: InsideAnswer[] = [];
    searchParts([alpha.part])("found", (from) => answers.push(from), { machine: "alpha", mission });
    expect(asked(alpha)).toEqual([{ query: "found" }]);
    const ids = Array.from({ length: count }, (_, at) => `s${at}`);
    alpha.server.replyTo(
      "sessions.search",
      result({
        epoch: "alpha",
        complete: true,
        sessions: ids.map((id, at) =>
          sessionEntity(
            id,
            2,
            at === 0 ? { mission: { id: mission } } : at === 1 ? { parent: "s0" } : {},
          ),
        ),
        places: ids.map((session) => ({
          session,
          item: "i4",
          seq: 4,
          time: 1,
          line: [{ text: "found", found: true }],
        })),
      }),
    );
    await settle();
    const last = answers.at(-1);
    expect(last?.state === "found" && last.places.map(({ session }) => session.id)).toEqual([
      "alpha/s0",
      "alpha/s1",
    ]);
    expect(last).toMatchObject(cut ? { cut } : {});
    expect(!!(last && "cut" in last)).toBe(!!cut);
  },
);
