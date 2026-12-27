import { hubMethods } from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { flush } from "../test/server";
import { idOf, memoryStorage, testHub, wayTo } from "../test/hub";

const stamp = (at: number) => ({ at, count: 0, by: "another-device" });
const memberIds = (state: { members?: { computer: string }[] }) =>
  state.members?.map(({ computer }) => computer);

async function chosen(...names: string[]) {
  const all = testHub(names);
  await flush();
  await all.hub.choose(all.computers[0]!.id);
  await flush();
  return all;
}

test("joins every connected computer to the chosen hub, with the way this app verified", async () => {
  const { computers, hub } = await chosen("Shelf", "Desk", "Lamp");
  const [shelf, desk, lamp] = computers;
  expect(memberIds(shelf!.hub())).toEqual([desk!.id, lamp!.id]);
  expect(desk!.of("hub.key")).toEqual([{ hub: shelf!.id }]);
  const [params] = desk!.of("hub.join");
  expect(params).toEqual({
    hub: shelf!.id,
    user: "ada",
    addresses: [...wayTo(1).addresses, { address: "hub.example", port: 22 }],
    hostKeys: wayTo(1).hostKeys,
  });
  expect(hubMethods["hub.join"].params.safeParse(params).success).toBe(true);
  expect(hub.picture().problems.size).toBe(0);
  expect(shelf!.of("computers.subscribe")).toEqual([]);
});

test("hands on no host key that it did not verify", async () => {
  const all = testHub(["Shelf", "Desk"]);
  all.trusted.set(all.computers[0]!.connection, { addresses: wayTo(1).addresses, hostKeys: [] });
  await flush();
  await all.hub.choose(idOf(1));
  await flush();
  expect(all.computers[1]!.of("hub.join")).toEqual([]);
  expect(all.hub.picture().problems.get(idOf(2))?.message).toMatch(/no host key for the hub/);
});

test("takes the way to this computer itself from its own server", async () => {
  const all = testHub(["Desk", "Lamp"], { isLocal: true });
  all.trusted.clear();
  await flush();
  await all.hub.choose(idOf(1));
  await flush();
  expect(all.computers[1]!.of("hub.join")).toMatchObject([{ hostKeys: wayTo(1).hostKeys }]);
});

test("joins nothing to a hub that another device chose, until the person confirms it here", async () => {
  const { hub, kept, computers } = testHub(["Shelf", "Desk"]);
  await flush();
  kept.write("hub.computer", idOf(1), stamp(5));
  await flush();
  expect(hub.choice.state()).toMatchObject({ computer: idOf(1), used: null });
  expect(computers.flatMap((one) => one.of("hub.key"))).toEqual([]);
  await hub.choose(idOf(1));
  await flush();
  expect(memberIds(computers[0]!.hub())).toEqual([idOf(2)]);
});

test("stops using its hub when another device chooses one, also after that is taken back", async () => {
  const { hub, kept, computers } = await chosen("Shelf", "Desk", "Lamp");
  kept.write("hub.computer", idOf(3), stamp(5));
  await flush();
  expect(hub.choice.state()).toMatchObject({ computer: idOf(3), used: null });
  expect(computers[2]!.of("hub.admit")).toEqual([]);
  kept.write("hub.computer", idOf(1), stamp(6));
  expect(hub.choice.state().used).toBeNull();
});

test("remembers the hub it uses after a new start", async () => {
  const { app } = await chosen("Shelf", "Desk");
  expect(app().choice.state().used).toBe(idOf(1));
});

test("joins a computer later that was not connected at first", async () => {
  const all = testHub(["Shelf", "Desk"]);
  const [shelf, desk] = all.computers;
  desk!.disconnect();
  await flush();
  await all.hub.choose(shelf!.id);
  await flush();
  expect(shelf!.hub().members).toEqual([]);
  desk!.connect();
  await flush();
  expect(memberIds(shelf!.hub())).toEqual([desk!.id]);
});

test("asks once for each pair of connections, and again when the person says so", async () => {
  const all = testHub(["Shelf", "Desk"]);
  const [shelf, desk] = all.computers;
  shelf!.answers["hub.admit"] = () => ({
    state: "failed",
    message: "No SSH server runs there.",
    command: "sudo systemctl enable --now ssh",
  });
  await flush();
  await all.hub.choose(shelf!.id);
  await flush();
  shelf!.tell({});
  await flush();
  expect(shelf!.of("hub.admit")).toHaveLength(1);
  expect(all.hub.picture().problems.get(desk!.id)).toEqual({
    message: "No SSH server runs there.",
    command: "sudo systemctl enable --now ssh",
  });
  await all.hub.join(desk!.id);
  expect(shelf!.of("hub.admit")).toHaveLength(2);
  desk!.connect();
  await flush();
  expect(shelf!.of("hub.admit")).toHaveLength(3);
});

const waits = { state: "failed", message: "Wait a minute.", waitMs: 20 };

test("waits when the hub says so, and joins by itself", async () => {
  const all = testHub(["Shelf", "Desk"]);
  const [shelf, desk] = all.computers;
  const admit = shelf!.answers["hub.admit"]!;
  shelf!.answers["hub.admit"] = () => waits;
  await flush();
  await all.hub.choose(shelf!.id);
  await expect.poll(() => shelf!.of("hub.admit").length).toBeGreaterThan(2);
  await expect.poll(() => [...all.hub.picture().waiting]).toEqual([desk!.id]);
  expect(all.hub.picture().problems.size).toBe(0);
  shelf!.answers["hub.admit"] = admit;
  await expect.poll(() => memberIds(shelf!.hub())).toEqual([desk!.id]);
  await flush();
  expect(all.hub.picture().waiting.size).toBe(0);
});

test("stops waiting for a hub that is turned off", async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const all = testHub(["Shelf", "Desk"]);
  const [shelf] = all.computers;
  shelf!.answers["hub.admit"] = () => waits;
  await vi.advanceTimersByTimeAsync(0);
  await all.hub.choose(shelf!.id);
  await vi.advanceTimersByTimeAsync(0);
  expect(all.hub.picture().waiting.size).toBe(1);
  await all.hub.choose(null);
  expect(all.hub.picture().waiting.size).toBe(0);
  await vi.advanceTimersByTimeAsync(10 * waits.waitMs);
  expect(shelf!.of("hub.admit")).toHaveLength(1);
});

test("a removed computer stays away until the person adds it, also from the next hub", async () => {
  const { hub, computers } = await chosen("Shelf", "Desk", "Lamp");
  const [shelf, desk, lamp] = computers;
  expect(await hub.remove({ computer: desk!.id, name: "Desk" })).toBe(true);
  desk!.connect();
  await flush();
  expect(memberIds(shelf!.hub())).toEqual([lamp!.id]);

  await hub.choose(lamp!.id);
  await flush();
  expect(lamp!.hub().removed).toEqual([{ computer: desk!.id, name: "Desk" }]);
  expect(memberIds(lamp!.hub())).toEqual([shelf!.id]);

  await hub.join(desk!.id, true);
  expect(memberIds(lamp!.hub())).toEqual([shelf!.id, desk!.id]);
  expect(lamp!.hub().removed).toEqual([]);

  await hub.choose(shelf!.id);
  await flush();
  expect(shelf!.hub().removed).toEqual([]);
  expect(memberIds(shelf!.hub())).toContain(desk!.id);
  expect(desk!.of("hub.join").at(-1)).toMatchObject({ hub: shelf!.id });

  await hub.remove({ computer: desk!.id, name: "Desk" });
  desk!.connect();
  await flush();
  expect(memberIds(shelf!.hub())).toEqual([lamp!.id]);
});

test("only adds back computers whose removal was reversed, even when they connect later", async () => {
  const { hub, computers } = await chosen("Shelf", "Desk", "Lamp", "Book", "Clock");
  const [shelf, desk, lamp, book, clock] = computers;
  await hub.remove({ computer: desk!.id, name: "Desk" });
  await hub.remove({ computer: book!.id, name: "Book" });
  await hub.choose(clock!.id);
  await flush();
  await hub.choose(lamp!.id);
  await flush();
  await hub.join(desk!.id, true);
  desk!.disconnect();
  await hub.choose(clock!.id);
  await flush();
  await hub.choose(shelf!.id);
  await flush();
  desk!.connect();
  await flush();
  expect(memberIds(shelf!.hub())).toContain(desk!.id);
  expect(memberIds(shelf!.hub())).not.toContain(book!.id);
});

test("confirming an offline hub does not undo an earlier removal", async () => {
  const { computers, hub, quit, appWith } = await chosen("Shelf", "Desk", "Lamp");
  const [shelf, desk, lamp] = computers;
  await hub.remove({ computer: desk!.id, name: "Desk" });
  await hub.choose(lamp!.id);
  await flush();
  quit();
  lamp!.disconnect();
  const other = appWith(memoryStorage());
  await flush();
  await other.hub.choose(lamp!.id);
  await other.hub.choose(shelf!.id);
  await flush();
  expect(shelf!.hub().removed).toEqual([{ computer: desk!.id, name: "Desk" }]);
  expect(memberIds(shelf!.hub())).not.toContain(desk!.id);

  lamp!.connect();
  await flush();
  await other.hub.choose(lamp!.id);
  await flush();
  await other.hub.join(desk!.id, true);
  await other.hub.choose(shelf!.id);
  await flush();
  expect(memberIds(shelf!.hub())).toContain(desk!.id);
});

test("a hub that never saw Desk cannot undo its removal", async () => {
  const { computers, hub, quit, appWith } = await chosen("Shelf", "Desk", "Lamp");
  const [shelf, desk, lamp] = computers;
  await hub.remove({ computer: desk!.id, name: "Desk" });
  quit();
  shelf!.disconnect();
  desk!.disconnect();
  const other = appWith(memoryStorage());
  await flush();
  await other.hub.choose(lamp!.id);
  shelf!.connect();
  await flush();
  expect(lamp!.hub().removed).toEqual([]);
  expect(memberIds(lamp!.hub())).toEqual([shelf!.id]);
  await other.hub.choose(shelf!.id);
  await flush();
  desk!.connect();
  await flush();
  expect(shelf!.hub().removed).toEqual([{ computer: desk!.id, name: "Desk" }]);
  expect(memberIds(shelf!.hub())).not.toContain(desk!.id);
});

test("replacing an unconfirmed hub uses its live list", async () => {
  const { computers, hub, quit, appWith } = await chosen("Shelf", "Desk", "Lamp", "Book");
  const [shelf, desk, lamp, book] = computers;
  await hub.remove({ computer: desk!.id, name: "Desk" });
  await hub.choose(lamp!.id);
  await flush();
  await hub.join(desk!.id, true);
  await hub.remove({ computer: book!.id, name: "Book" });
  quit();
  const other = appWith(memoryStorage());
  await flush();
  expect(other.hub.choice.state().used).toBeNull();
  await other.hub.choose(shelf!.id);
  await flush();
  expect(memberIds(shelf!.hub())).toContain(desk!.id);
  expect(shelf!.hub().removed).toEqual([{ computer: book!.id, name: "Book" }]);
});

test("names the computers that a hub was not taken off yet, until they are connected", async () => {
  const { hub, computers } = await chosen("Shelf", "Desk", "Lamp");
  const [shelf, desk] = computers;
  shelf!.disconnect();
  desk!.disconnect();
  await flush();
  desk!.hears = () => {};
  await hub.choose(null);
  await flush();
  expect(hub.choice.state().left.map(({ name }) => name)).toEqual(["Shelf", "Desk"]);
  shelf!.connect();
  await flush();
  expect(hub.choice.state().left.map(({ name }) => name)).toEqual(["Desk"]);
  desk!.connect();
  await flush();
  expect(hub.choice.state().left.map(({ name }) => name)).toEqual(["Desk"]);
  desk!.tell({ hub: null });
  expect(hub.choice.state().left).toEqual([]);
});

test("tells a computer whose server knows no hub from one that does", async () => {
  const { hub, computers } = await chosen("Shelf", "Desk");
  computers[1]!.connect([]);
  await flush();
  expect(hub.picture().old).toEqual(new Set([idOf(2)]));
  expect(hub.picture().states.has(idOf(2))).toBe(false);
});

test("forgets a connection that was removed", async () => {
  const { hub, computers } = await chosen("Shelf");
  const stop = hub.follow(computers[0]!.connection, computers[0]!.server);
  await flush();
  stop();
  expect(hub.picture().states.size).toBe(0);
});
