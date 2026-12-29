import {
  accessCommitment,
  accessLifetimeMs,
  accessNumber,
  accessRandom,
  type AccessOpening,
  type AccessOutcome,
} from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import type { DesktopMachines, JoinResult } from "../machines";
import { connectTo } from "./asking";
import type { AskedEvent, Link } from "./links";
import { listed, testLinks } from "./test-links";

const lathe = listed(1, "Lathe");
const kiln = listed(2, "Kiln");
const press = listed(3, "Press");
const request = "a".repeat(32);
const noAccess: JoinResult = { state: "no-access" };

function setup(answers: Partial<Record<string, JoinResult[]>> = {}, hasKey = true) {
  const net = testLinks();
  const join = vi.fn<NonNullable<DesktopMachines["join"]>>(
    async ({ name }) => answers[name]?.shift() ?? noAccess,
  );
  const joined = vi.fn();
  const device = async () => (hasKey ? { name: "Bellows", key: accessRandom() } : undefined);
  const carrying = { "access.ask": () => ({ request, expiresInMs: 1000 }) };
  const connect = (computers = [kiln], savedMachine?: string) =>
    connectTo(computers, { links: net.links, desktop: { join, device }, savedMachine, joined });
  const offer = (link: Link, value = accessRandom(), to = request) => {
    net.tell(link, {
      kind: "event",
      name: "access.offered",
      data: { request: to, value },
    } as AskedEvent);
    return value;
  };
  const end = (link: Link, outcome: Partial<AccessOutcome> = {}) =>
    net.tell(link, {
      kind: "event",
      name: "access.ended",
      data: { request, done: [], problems: [], ...outcome },
    } as unknown as AskedEvent);
  const asked = () => vi.waitFor(() => expect(net.of("access.ask")).toHaveLength(1));
  return { ...net, carrying, join, joined, connect, offer, end, asked };
}

const ended = (connecting: ReturnType<typeof connectTo>) =>
  vi.waitFor(() => {
    const state = connecting.state();
    if (state.step !== "ended") throw new Error(state.step);
    return state;
  });

const numbered = (connecting: ReturnType<typeof connectTo>) =>
  vi.waitFor(() => expect(connecting.state()).toHaveProperty("number"));

/** A request whose carrying server says by itself that this device was let in. */
async function letInByServer(done = [kiln.id], savedMachine?: string) {
  const t = setup();
  const link = t.add(lathe, t.carrying);
  const connecting = t.connect([kiln], savedMachine);
  await t.asked();
  t.offer(link);
  await numbered(connecting);
  t.end(link, { letIn: true, done });
  return { ...t, link, connecting, onlyTried: () => t.join.mock.calls.map(([, way]) => way) };
}

test("Pair again waits for approval and cannot succeed for a different connection", async () => {
  const { connecting, join, joined } = await letInByServer([kiln.id], "second");
  expect(join).not.toHaveBeenCalled();
  join.mockResolvedValueOnce({ state: "joined", id: "first" });
  connecting.compared(true);
  expect(await ended(connecting)).toMatchObject({ end: "problems", connected: [] });
  expect(joined).not.toHaveBeenCalled();
  expect(connecting.remaining()).toEqual([kiln]);
});

test("closing ignores a successful join that arrives late", async () => {
  const { connect, joined } = setup({ Kiln: [{ state: "joined", id: "m1" }] });
  const connecting = connect();
  connecting.close();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(joined).not.toHaveBeenCalled();
  expect(connecting.remaining()).toEqual([kiln]);
});

test("a server that says let in by itself connects to nothing while the person says no", async () => {
  const { connecting, onlyTried } = await letInByServer();
  expect(connecting.state()).toMatchObject({ step: "comparing" });
  connecting.compared(false);
  connecting.compared(true);
  expect(await ended(connecting)).toMatchObject({ end: "not-same", waiting: ["Kiln"] });
  expect(onlyTried()).toEqual(["try"]);
});

test("let in before a number was shown is ignored", async () => {
  const { connect, add, carrying, asked, end, join } = setup();
  const link = add(lathe, carrying);
  const connecting = connect();
  await asked();
  end(link, { letIn: true, done: [kiln.id] });
  connecting.compared(true);
  expect(connecting.state()).toMatchObject({ step: "asking" });
  expect(join).toHaveBeenCalledTimes(1);
});

test("let in at a computer that was not asked for asks nothing and connects to nothing", async () => {
  const { connecting, onlyTried } = await letInByServer([press.id]);
  connecting.compared(true);
  expect(await ended(connecting)).toMatchObject({
    end: "problems",
    connected: [],
    problems: [{ name: "Kiln", problem: "not-connected" }],
  });
  expect(onlyTried()).toEqual(["try"]);
});

test("closing, a lost connection and five minutes without an answer connect to nothing", async () => {
  const lost = await letInByServer();
  lost.drop(lost.link);
  expect(await ended(lost.connecting)).toMatchObject({ end: "lost" });
  const closed = await letInByServer();
  closed.connecting.close();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const late = await letInByServer();
    await vi.advanceTimersByTimeAsync(accessLifetimeMs);
    expect(late.connecting.state()).toMatchObject({ step: "ended", end: "expired" });
    for (const { connecting, onlyTried } of [lost, closed, late]) {
      connecting.compared(true);
      expect(onlyTried()).toEqual(["try"]);
    }
  } finally {
    vi.useRealTimers();
  }
});

test("connects without a question where this device has access", async () => {
  const { connect, joined, add, carrying, of } = setup({
    Kiln: [{ state: "joined", id: "m1" }],
  });
  add(lathe, carrying);
  expect(await ended(connect())).toMatchObject({ end: "connected", connected: ["Kiln"] });
  expect(joined).toHaveBeenCalledExactlyOnceWith("m1", kiln);
  expect(of("access.ask")).toEqual([]);
});

test("opens only after another device gave its value, and keeps to the first one", async () => {
  const { connect, add, carrying, asked, of, offer, end, join } = setup({
    Kiln: [noAccess, { state: "joined", id: "m1" }],
  });
  const link = add(lathe, carrying);
  const connecting = connect();
  await asked();
  expect(connecting.state()).toMatchObject({ step: "asking", waiting: ["Kiln"] });
  expect(connecting.state()).not.toHaveProperty("number");
  expect(of("access.open")).toEqual([]);
  const value = offer(link);
  offer(link);
  await vi.waitFor(() => expect(of("access.open")).toHaveLength(1));
  const opened = of("access.open")[0]!.params as { value: string; opening: AccessOpening };
  expect(opened.value).toBe(value);
  expect(opened.opening.computers).toEqual([{ id: kiln.id, hostKeys: kiln.hostKeys }]);
  expect(of("access.ask")[0]!.params).toEqual({
    commitment: await accessCommitment(opened.opening),
    computers: [kiln.id],
  });
  expect(connecting.state()).toMatchObject({ number: await accessNumber(opened.opening, value) });
  end(link, { letIn: true, done: [kiln.id] });
  const number = await accessNumber(opened.opening, value);
  expect(connecting.state()).toMatchObject({ step: "comparing", number, waiting: ["Kiln"] });
  expect(join).toHaveBeenCalledTimes(1);
  connecting.compared(true);
  expect(await ended(connecting)).toMatchObject({ end: "connected", connected: ["Kiln"] });
  expect(join.mock.calls.map(([, way]) => way)).toEqual(["try", "let-in"]);
});

test("an answer to the request of another device is ignored", async () => {
  const { connect, add, carrying, asked, of, offer } = setup();
  const link = add(lathe, carrying);
  connect();
  await asked();
  offer(link, accessRandom(), "b".repeat(32));
  const value = offer(link);
  await vi.waitFor(() => expect(of("access.open")).toHaveLength(1));
  expect(of("access.open")[0]!.params).toMatchObject({ value });
});

test("hears another device that answers before the server's reply to the request", async () => {
  const { connect, add, offer, of } = setup();
  const link: Link = add(lathe, {
    "access.ask": () => {
      offer(link);
      return { request, expiresInMs: 1000 };
    },
  });
  const connecting = connect();
  await vi.waitFor(() => expect(connecting.state()).toHaveProperty("number"));
  expect(of("access.open")).toHaveLength(1);
});

test("says by name what the other device could not do", async () => {
  const { connect, add, carrying, asked, offer, end, join } = setup({
    Kiln: [noAccess, { state: "joined", id: "m1" }],
  });
  const link = add(lathe, carrying);
  const connecting = connect([kiln, press]);
  await asked();
  offer(link);
  await numbered(connecting);
  end(link, {
    letIn: true,
    done: [kiln.id, lathe.id],
    problems: [{ id: press.id, reason: "failed" }],
  });
  expect(connecting.state()).toMatchObject({ step: "comparing", waiting: ["Kiln"] });
  connecting.compared(true);
  expect(await ended(connecting)).toMatchObject({
    end: "problems",
    connected: ["Kiln"],
    problems: [{ name: "Press", problem: "not-let-in" }],
  });
  expect(join.mock.calls.slice(2)).toEqual([[kiln, "let-in"]]);
});

test("another host key, and a computer that does not answer, are said and not asked for", async () => {
  const { connect, of, add, carrying } = setup({
    Kiln: [{ state: "other-key" }],
    Press: [{ state: "unreachable" }],
  });
  add(lathe, carrying);
  expect(await ended(connect([kiln, press]))).toMatchObject({
    end: "problems",
    problems: [
      { name: "Kiln", problem: "other-key" },
      { name: "Press", problem: "unreachable" },
    ],
  });
  expect(of("access.ask")).toEqual([]);
});

test("says why it cannot ask", async () => {
  expect(await ended(setup().connect())).toMatchObject({ end: "not-connected" });
  const old = setup();
  old.hasOld();
  expect(await ended(old.connect())).toMatchObject({ end: "old-servers" });
  expect(await ended(setup({}, false).connect())).toMatchObject({ end: "no-key" });
  const busy = setup();
  busy.add(lathe, { "access.ask": () => undefined });
  expect(await ended(busy.connect())).toMatchObject({ end: "lost" });
});

test("a refusal, the end of the time and a lost connection each end it", async () => {
  for (const [how, wanted] of [
    ["refuse", "refused"],
    ["expire", "expired"],
    ["drop", "lost"],
  ]) {
    const { connect, add, carrying, asked, offer, end, drop, of } = setup();
    const link = add(lathe, carrying);
    const connecting = connect();
    await asked();
    offer(link);
    await vi.waitFor(() => expect(of("access.open")).toHaveLength(1));
    if (how === "refuse") end(link, { letIn: false });
    else if (how === "expire") end(link);
    else drop(link);
    expect(await ended(connecting)).toMatchObject({ end: wanted });
  }
});

test("closing takes the request back", async () => {
  const { connect, add, carrying, asked, of } = setup();
  add(lathe, carrying);
  const connecting = connect();
  await asked();
  connecting.close();
  await vi.waitFor(() => expect(of("access.cancel")).toHaveLength(1));
});

test("the deadline cancels both original requests and a later connection gets none", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { connect, add, carrying, of } = setup();
    add(lathe, carrying);
    add(press, carrying);
    const connecting = connect();
    await vi.waitFor(() => expect(of("access.ask")).toHaveLength(2));
    await vi.advanceTimersByTimeAsync(60_000);
    add(listed(4, "Drill"), carrying);
    await vi.advanceTimersByTimeAsync(accessLifetimeMs - 60_000);
    expect(of("access.ask")).toHaveLength(2);
    expect(connecting.state()).toMatchObject({ step: "ended", end: "expired" });
    expect(of("access.cancel").map(({ machine }) => machine)).toEqual(["Lathe", "Press"]);
  } finally {
    vi.useRealTimers();
  }
});

test("an answer past the deadline expires even before the timer runs", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const { connect, add, carrying, asked, offer, end, of } = setup();
    const link = add(lathe, carrying);
    const connecting = connect();
    await asked();
    offer(link);
    await numbered(connecting);
    vi.setSystemTime(Date.now() + accessLifetimeMs);
    end(link, { letIn: true, done: [kiln.id] });
    expect(connecting.state()).toMatchObject({ step: "ended", end: "expired" });
    expect(of("access.cancel")).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

test("a full server cannot keep a request alive when the other server expires or disconnects", async () => {
  for (const how of ["expire", "drop"]) {
    const { connect, add, carrying, of, end, drop } = setup();
    const link = add(lathe, carrying);
    add(press, { "access.ask": () => undefined });
    const connecting = connect();
    await vi.waitFor(() => expect(of("access.ask")).toHaveLength(2));
    expect(connecting.state().step).toBe("asking");
    if (how === "expire") end(link);
    else drop(link);
    expect.soft(connecting.state()).toMatchObject({
      step: "ended",
      end: how === "expire" ? "expired" : "lost",
    });
  }
});

test("losing the only carrier while another computer is connected says to ask again", async () => {
  const { connect, add, carrying, asked, drop } = setup();
  const link = add(lathe, carrying);
  const connecting = connect();
  await asked();
  add(press, carrying);
  drop(link);
  expect(connecting.state()).toMatchObject({ step: "ended", end: "lost" });
});
