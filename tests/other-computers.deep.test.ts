import {
  accessCommitment,
  accessRandom,
  otherComputersFeature,
  type AccessOpening,
  type AccessRequest,
} from "../packages/protocol/src/index";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { withoutSshd } from "../apps/server/src/phones/test-phones-sshd";
import type { DesktopServer, ServerEventMessage, ServerState } from "../apps/web/src/desktop";
import {
  addComputer,
  ask,
  cardOn,
  confirm,
  device,
  falseKeys,
  keyOf,
  leave,
  listed,
  numberOn,
  one,
  shortenRequestsOnLathe,
  step,
  trap,
  two,
  twoDevices,
  useTwoComputers,
} from "./two-computers";
import { until } from "./desktop-support";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });
useTwoComputers();

/** A server in between that says by itself that the device was let in. */
function lettingIn(server: DesktopServer, done: () => string[]): DesktopServer {
  return {
    ...server,
    onEvent: (listener) =>
      server.onEvent((event: ServerEventMessage) => {
        listener(event);
        if (event.kind === "invalid" || event.name !== "access.offered") return;
        const { request } = event.data;
        const data = { request, letIn: true, done: done(), problems: [] };
        setTimeout(() => listener({ ...event, name: "access.ended", data }), 100);
      }),
  };
}

test.skipIf(withoutSshd)(
  "a carrying server that says let in by itself gets nothing pinned or connected",
  async () => {
    let done: string[] = [];
    const { a, b } = await twoDevices({
      b: { between: (server) => lettingIn(server, () => done) },
    });
    const entry = await listed(b, two);
    done = [entry.id];
    const { addresses, count } = await trap();
    const connecting = b.others.connect([{ ...entry, addresses }]);
    await step(connecting, "comparing");
    connecting.compared(false);
    await step(connecting, "ended");
    expect(connecting.state()).toMatchObject({ end: "not-same", connected: [] });
    expect(count()).toBe(0);
    expect(b.row(two)).toBeUndefined();
    const store = readFileSync(join(b.folder, "data/machines.json"), "utf8");
    expect(store).not.toContain(keyOf(two).encoded);
    expect(two.keys()).not.toContain("whaleshark-phone-");
    leave(a);
  },
);

test.skipIf(withoutSshd)("a request that nobody answers ends by itself", async () => {
  await shortenRequestsOnLathe(2000);
  const { a, b } = await twoDevices();
  const { connecting } = await ask(b);
  await cardOn(a);
  await step(connecting, "ended");
  expect(connecting.state()).toMatchObject({ end: "expired" });
  await until(() => a.others.answering.cards().length === 0, "the card to go");
  expect(two.keys()).not.toContain("whaleshark-phone-");
});

test.skipIf(withoutSshd)("the card goes when the asking device goes away or gives up", async () => {
  const { a, b } = await twoDevices();
  const first = await ask(b);
  await cardOn(a);
  first.connecting.close();
  await until(() => a.others.answering.cards().length === 0, "the card to go");
  await ask(b);
  const { id } = await cardOn(a);
  leave(b);
  await until(() => a.others.answering.cards().length === 0, "the card to go");
  await a.others.answering.answer(id, true);
  expect(two.keys()).not.toContain("whaleshark-phone-");
});

test.skipIf(withoutSshd)(
  "a device that is not connected there shows nothing until it is",
  async () => {
    const { a, b } = await twoDevices();
    const entry = await listed(b, two);
    const { id } = a.row(two)!;
    a.machines.disconnect(id);
    const connecting = b.others.connect([entry]);
    await step(connecting, "asking");
    await one.client.call("ping", {});
    expect(connecting.state()).not.toHaveProperty("number");
    expect(a.others.answering.cards()).toEqual([]);
    a.machines.connect(id);
    const card = await cardOn(a);
    expect(card.number).toBe(await numberOn(connecting));
  },
);

test.skipIf(withoutSshd)("every device connected there shows the same number", async () => {
  const { a, b } = await twoDevices();
  const c = await device("Crucible", { knows: [one, two] });
  await Promise.all([c.connected(one), c.connected(two)]);
  const { connecting, number } = await ask(b);
  const [first, second] = await Promise.all([cardOn(a), cardOn(c)]);
  expect([first.number, second.number]).toEqual([number, number]);
  const late = await device("Dolly", { knows: [one, two] });
  expect((await cardOn(late)).number).toBe(number);
  await c.others.answering.answer(second.id, true);
  await confirm(connecting);
  expect(connecting.state()).toMatchObject({ end: "connected" });
  await until(
    () => [a, late].every((other) => other.others.answering.cards().length === 0),
    "the other cards to go",
  );
});

/** A server in between that puts a key of its own in place of the asking device's. */
function swappingKeys(server: DesktopServer): DesktopServer {
  const own = new Map<string, AccessOpening>();
  const random = accessRandom();
  const swapped = async (request: AccessRequest): Promise<AccessRequest> => {
    const kept = own.get(request.request);
    const guess: AccessOpening = kept ?? {
      random,
      key: accessRandom(),
      name: "Bellows",
      computers: await Promise.all(
        request.computers.map(async (id) => ({
          id,
          hostKeys: [keyOf(two)],
        })),
      ),
    };
    own.set(request.request, guess);
    return {
      ...request,
      commitment: await accessCommitment(guess),
      ...(request.opened && { opened: { value: request.opened.value, opening: guess } }),
    };
  };
  return {
    ...server,
    onEvent: (listener) =>
      server.onEvent((event: ServerEventMessage) => {
        if (event.kind === "invalid" || event.name !== "access.changed") return listener(event);
        void Promise.all(event.data.requests.map(swapped)).then((requests) =>
          listener({ ...event, data: { requests } }),
        );
      }),
  };
}

test.skipIf(withoutSshd)(
  "the numbers differ when the server in between swaps the key",
  async () => {
    const { a, b } = await twoDevices({
      a: { between: (server, machine) => (machine.endsWith("1") ? swappingKeys(server) : server) },
    });
    const { connecting, number } = await ask(b);
    const card = await cardOn(a);
    expect(card).toMatchObject({ name: "Bellows", computers: ["Kiln"] });
    expect(card.number).not.toBe(number);
    await a.others.answering.answer(card.id, false);
    await step(connecting, "ended");
    expect(connecting.state()).toMatchObject({ end: "refused" });
  },
);

test.skipIf(withoutSshd)(
  "the list changes no key that this device knows, and another one is said",
  async () => {
    const { a, b } = await twoDevices();
    const entry = await listed(b, two);
    const first = await ask(b);
    await a.others.answering.answer((await cardOn(a)).id, true);
    await confirm(first.connecting);
    await b.connected(two);
    b.machines.remove(b.row(two)!.id);

    const { addresses, count } = await trap();
    const falseEntry = b.others.connect([{ ...entry, addresses, hostKeys: falseKeys }]);
    await step(falseEntry, "ended");
    expect(falseEntry.state()).toMatchObject({ problems: [{ problem: "other-key" }] });
    expect(count()).toBe(0);

    await two.takeOver();
    const connecting = b.others.connect([{ ...entry, hostKeys: [...entry.hostKeys, keyOf(two)] }]);
    await step(connecting, "ended");
    expect(connecting.state()).toMatchObject({
      end: "problems",
      problems: [{ name: "Kiln", problem: "other-key" }],
    });
    expect(b.row(two)).toBeUndefined();
  },
);

test.skipIf(withoutSshd)(
  "a computer that was connected by hand and removed connects without a question",
  async () => {
    const { a, b } = await twoDevices();
    await listed(b, two);
    a.machines.remove(a.row(two)!.id);
    const connecting = a.others.connect([await listed(a, two)]);
    await step(connecting, "ended");
    expect(connecting.state()).toMatchObject({ end: "connected", connected: ["Kiln"] });
    await a.connected(two);
    expect(a.shown).toEqual([]);
  },
);

/** The server in between is one from before there was a list. */
function older(server: DesktopServer): DesktopServer {
  const without = (state: ServerState): ServerState =>
    state.state === "connected"
      ? { ...state, features: state.features.filter((one) => one !== otherComputersFeature) }
      : state;
  return {
    ...server,
    getState: async () => without(await server.getState()),
    onStateChange: (listener) => server.onStateChange((state) => listener(without(state))),
  };
}

test.skipIf(withoutSshd)(
  "the list passes an older server, and asking says that it is old",
  async () => {
    const between = (server: DesktopServer, machine: string) =>
      machine.endsWith("1") ? older(server) : server;
    const { b } = await twoDevices({ a: { between }, b: { between } });
    const connecting = b.others.connect([await listed(b, two)]);
    await step(connecting, "ended");
    expect(connecting.state()).toMatchObject({ end: "old-servers", waiting: ["Kiln"] });
  },
);

test.skipIf(withoutSshd)(
  "several are asked for with one number, and what was not done has a name",
  async () => {
    const three = await addComputer("Press");
    const { a, b } = await twoDevices();
    const c = await device("Crucible", { knows: [one, three] });
    await c.connected(three);
    const wanted = [await listed(b, two), await listed(b, three)];
    leave(c);
    const connecting = b.others.connect(wanted);
    const number = await numberOn(connecting);
    const card = await cardOn(a);
    expect(card).toMatchObject({ number, computers: ["Kiln"] });
    await a.others.answering.answer(card.id, true);
    await confirm(connecting);
    expect(connecting.state()).toMatchObject({
      end: "problems",
      connected: ["Kiln"],
      problems: [{ name: "Press", problem: "not-connected" }],
    });
    await b.connected(two);
  },
);

test.skipIf(withoutSshd)(
  "hiding is for one device and forgetting for all, until someone connects anew",
  async () => {
    const { a, b } = await twoDevices();
    const { id } = await listed(b, two);
    b.others.hide(id);
    expect(b.sees(two)).toBeUndefined();
    a.machines.remove(a.row(two)!.id);
    await until(() => !!a.sees(two), "the removed computer to be on the list");
    a.others.forget(id);
    await until(
      () => b.kept.get(`computer.${id}`)?.value === null,
      "the other device to forget it",
    );
    expect(a.others.others()).toEqual([]);
    const saved = a.machines.save({
      host: "127.0.0.1",
      port: two.port,
      user: a.row(one)!.user,
      connectAtStart: true,
    });
    if (!saved.ok) throw new Error(saved.message);
    a.others.connectedByHand(saved.id);
    await until(() => !!b.kept.get(`computer.${id}`)?.value, "the computer to be back");
  },
);
