import {
  accessCommitment,
  accessRandom,
  type AccessOpening,
  type AccessRequest,
  type ListedComputer,
} from "../packages/protocol/src/index";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { hasFingerprint } from "../apps/desktop/src/ssh/known-keys";
import { withoutSshd } from "../apps/server/src/phones/test-phones-sshd";
import type { DesktopServer, ServerEventMessage } from "../apps/web/src/desktop";
import {
  ask,
  cardOn,
  confirm,
  falseKeys,
  keyOf,
  leave,
  listed,
  one,
  step,
  trap,
  two,
  twoDevices,
  useTwoComputers,
} from "./two-computers";
import { until } from "./desktop-support";
import { type Device } from "./person-computers";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });
useTwoComputers();

test.skipIf(withoutSshd)(
  "a device sees the other's computer, asks, is let in and connects with a pinned host key",
  async () => {
    const { a, b } = await twoDevices();
    const entry = await listed(b, two);
    expect(entry).toMatchObject({
      name: "Kiln",
      addresses: [{ address: "127.0.0.1", port: two.port }],
    });
    expect(a.others.others()).toEqual([]);
    expect(b.row(two)).toBeUndefined();

    const { connecting, number } = await ask(b);
    const card = await cardOn(a);
    expect(card).toMatchObject({ name: "Bellows", number, computers: ["Kiln"], step: "asked" });
    expect(number).toMatch(/^\d{6}$/);
    expect(two.keys()).not.toContain("whaleshark-phone-");
    expect(b.others.answering.cards()).toEqual([]);

    await a.others.answering.answer(card.id, true);
    await confirm(connecting);
    expect(connecting.state()).toMatchObject({ end: "connected", connected: ["Kiln"] });
    await b.connected(two);
    expect(a.others.answering.cards()).toEqual([]);
    expect(b.others.others()).toEqual([]);
    expect(two.keys()).toMatch(/^restrict,command=.* whaleshark-phone-[0-9a-f]{32}$/m);
    expect(one.keys()).not.toContain("whaleshark-phone-");
    expect((await two.client.call("phones.subscribe", {})).phones).toMatchObject([
      { name: "Bellows", connected: true },
    ]);

    const store = readFileSync(join(b.folder, "data/machines.json"), "utf8");
    expect(store).toContain(two.hostKey.split(" ")[1]!.trim());
    const key = join(b.folder, "data/ssh/id_ed25519");
    expect(statSync(key).mode & 0o777).toBe(0o600);
    expect(statSync(join(b.folder, "data/ssh")).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(b.folder, "known_hosts"), "utf8")).not.toContain(String(two.port));
    expect(existsSync(join(b.folder, ".ssh"))).toBe(false);

    const { id } = b.row(two)!;
    b.machines.remove(id);
    const again = b.others.connect([await listed(b, two)]);
    await step(again, "ended");
    expect(again.state()).toMatchObject({ end: "connected" });
    expect(a.others.answering.cards()).toEqual([]);
  },
);

test.skipIf(withoutSshd)(
  "a refused device gets no key, and has to be asked for again",
  async () => {
    const { a, b } = await twoDevices();
    const { connecting } = await ask(b);
    await a.others.answering.answer((await cardOn(a)).id, false);
    await step(connecting, "ended");
    expect(connecting.state()).toMatchObject({ end: "refused", connected: [], problems: [] });
    expect(two.keys()).not.toContain("whaleshark-phone-");
    expect(b.row(two)).toBeUndefined();
    expect(a.others.answering.cards()).toEqual([]);

    const again = await ask(b);
    expect((await cardOn(a)).number).toBe(again.number);
  },
);

const connectionsOf = (on: Device) => on.machines.list().length;

test.skipIf(withoutSshd)(
  "nothing connects to a computer this device never met before a number was compared",
  async () => {
    const { a, b } = await twoDevices();
    const { addresses, count } = await trap();
    const before = connectionsOf(b);
    const falseEntry = { ...(await listed(b, two)), addresses, hostKeys: falseKeys };
    const connecting = b.others.connect([falseEntry]);
    await step(connecting, "ended");
    expect(connecting.state()).toMatchObject({
      end: "problems",
      problems: [{ name: "Kiln", problem: "other-key" }],
    });
    expect([count(), b.shown, connectionsOf(b)]).toEqual([0, [], before]);
    expect(a.others.answering.cards()).toEqual([]);
    expect(two.keys()).not.toContain("whaleshark-phone-");

    two.letIn(b.publicKey);
    const right = await ask(b);
    expect((await cardOn(a)).number).toBe(right.number);
    expect(b.row(two)).toBeUndefined();
  },
);

test.skipIf(withoutSshd)(
  "a joined computer whose host key changes is not connected to",
  async () => {
    const { a, b } = await twoDevices();
    const { connecting } = await ask(b);
    await a.others.answering.answer((await cardOn(a)).id, true);
    await confirm(connecting);
    await b.connected(two);
    await two.takeOver();
    const { id } = b.row(two)!;
    b.machines.disconnect(id);
    b.machines.connect(id);
    await until(() => b.row(two)?.state.state === "needs-person", "the changed key to be noticed");
    expect(b.row(two)?.state).toMatchObject({
      reason: "host-key-changed",
      message: expect.stringContaining("Another computer than Kiln answered"),
    });
  },
);

test.skipIf(withoutSshd)(
  "signing in by hand shows the fingerprint first, and stops at another key than the list has",
  async () => {
    const { b } = await twoDevices();
    const { hostKeys, user } = await listed(b, two);
    two.letIn(b.publicKey);
    const byHand = (keys: ListedComputer["hostKeys"]) => {
      const { port } = two;
      const saved = b.machines.save({
        host: "127.0.0.1",
        port,
        user,
        connectAtStart: true,
        expected: { name: "Kiln", hostKeys: keys },
      });
      if (!saved.ok) throw new Error(saved.message);
      return saved.id;
    };
    const stops = async (id: string) => {
      await until(() => b.row(two)?.state.state === "needs-person", "the other key to be noticed");
      expect(b.row(two)?.state).toMatchObject({
        reason: "not-listed",
        message: expect.stringContaining("not the one on your list for Kiln"),
      });
      b.machines.remove(id);
    };
    await stops(byHand(falseKeys));
    expect(b.shown).toEqual([]);

    byHand(hostKeys);
    await until(() => b.shown.length === 1, "the fingerprint");
    const [prompt] = b.shown;
    if (prompt?.kind !== "host-key") throw new Error(prompt?.kind);
    expect(hasFingerprint(keyOf(two), prompt.fingerprint)).toBe(true);
    expect(b.row(two)?.state.state).not.toBe("connected");
    b.answer(prompt, "yes");
    await b.connected(two);

    b.machines.remove(b.row(two)!.id);
    await stops(byHand(falseKeys));
    expect(b.shown).toHaveLength(1);
  },
);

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
