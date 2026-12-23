import {
  accessCommitment,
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
  const connect = (computers = [kiln]) =>
    connectTo(computers, { links: net.links, desktop: { join, device }, joined });
  const offer = (link: Link, value = accessRandom()) => {
    net.tell(link, {
      kind: "event",
      name: "access.offered",
      data: { request, value },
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
  expect(await ended(connecting)).toMatchObject({ end: "connected", connected: ["Kiln"] });
  expect(join.mock.calls.map(([, way]) => way)).toEqual(["try", "let-in"]);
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
  const { connect, add, carrying, asked, offer, end } = setup({
    Kiln: [noAccess, { state: "joined", id: "m1" }],
  });
  const link = add(lathe, carrying);
  const connecting = connect([kiln, press]);
  await asked();
  offer(link);
  end(link, {
    letIn: true,
    done: [kiln.id],
    problems: [{ id: press.id, reason: "failed" }],
  });
  expect(await ended(connecting)).toMatchObject({
    end: "problems",
    connected: ["Kiln"],
    problems: [{ name: "Press", problem: "not-let-in" }],
  });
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

test("closing takes the request back, and so does using the password", async () => {
  const first = setup();
  first.add(lathe, first.carrying);
  const closed = first.connect();
  await first.asked();
  closed.close();
  await vi.waitFor(() => expect(first.of("access.cancel")).toHaveLength(1));

  const second = setup({ Kiln: [noAccess, { state: "joined", id: "m1" }] });
  second.add(lathe, second.carrying);
  const byHand = second.connect();
  await second.asked();
  await byHand.usePassword();
  expect(second.of("access.cancel")).toHaveLength(1);
  expect(second.join).toHaveBeenLastCalledWith(kiln, "password");
  expect(byHand.state()).toMatchObject({ step: "ended", end: "connected" });
});
