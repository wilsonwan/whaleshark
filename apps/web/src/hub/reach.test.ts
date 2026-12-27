import { hubFeature, otherComputersFeature, savedSettingsFeature } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { flush } from "../test/server";
import { idOf, testHub } from "../test/hub";
import { placesOf, reachedPlaces } from "./words";

const stamp = (at: number) => ({ at, count: 0, by: "another-device" });
const later = () => stamp(Date.now() + 1000);

async function chosen(...names: string[]) {
  const all = testHub(names);
  await flush();
  await all.hub.choose(idOf(1));
  await flush();
  const asked = () => all.computers.map((one) => one.of("hub.reach"));
  const texts = () =>
    reachedPlaces(
      idOf(1),
      all.hub.known(),
      all.hub.picture(),
      all.hub.choice.state().reach.leftOut,
      300_042,
    ).map(({ name, text, isOn }) => [name, text, isOn]);
  return { ...all, asked, texts };
}
const on = { hub: idOf(1), on: true };
const off = { hub: idOf(1), on: false };

test("one switch turns it on at the hub and at every computer, and one that comes later follows", async () => {
  const { hub, computers, asked, kept, ways } = await chosen("Shelf", "Desk", "Lamp");
  expect(asked()).toEqual([[], [], []]);
  computers[2]!.disconnect();
  hub.letReach(true);
  await flush();
  expect(asked()).toEqual([[on], [on], []]);
  expect(kept.get("hub.reach")?.value).toBe(true);
  computers[2]!.connect();
  await flush();
  expect(asked()[2]).toEqual([on]);
  computers[0]!.tell({ reach: { on: true, computers: [idOf(2), idOf(3)] } });
  expect(ways.at(-1)).toEqual({
    hub: computers[0]!.connection,
    computers: [idOf(2), idOf(3)],
  });
  hub.letReach(false);
  await flush();
  expect(asked()).toEqual([
    [on, off],
    [on, off],
    [on, off],
  ]);
  expect(ways.at(-1)).toBeNull();
});

test("a computer left out is asked to end it, and the hub does not lead there", async () => {
  const { hub, computers, asked, ways, texts } = await chosen("Shelf", "Desk", "Lamp");
  hub.letReach(true);
  await flush();
  computers[0]!.tell({ reach: { on: true, computers: [idOf(2), idOf(3)] } });
  hub.leaveOut(idOf(2), true);
  await flush();
  expect(asked()[1]).toEqual([on, off]);
  expect(ways.at(-1)!.computers).toEqual([idOf(3)]);
  expect(texts()).toEqual([
    ["Desk", "Left out", false],
    ["Lamp", "Can be reached through the hub", true],
  ]);
  hub.leaveOut(idOf(2), false);
  await flush();
  expect(asked()[1]).toEqual([on, off, on]);
});

test("another device's switch does nothing here before the person says so", async () => {
  const { hub, kept, asked, ways, computers } = await chosen("Shelf", "Desk");
  kept.write("hub.reach", true, later());
  computers[0]!.tell({ reach: { on: true, computers: [idOf(2)] } });
  await flush();
  expect(hub.choice.state().reach).toMatchObject({ isOn: true, isUsed: false });
  expect(asked()).toEqual([[], []]);
  expect(ways).toEqual([null]);
  hub.letReach(true);
  await flush();
  expect(asked()).toEqual([[], [on]]);
  expect(ways).toEqual([null, { hub: computers[0]!.connection, computers: [idOf(2)] }]);
  computers[0]!.disconnect();
  expect(ways.at(-1)).toEqual({ hub: computers[0]!.connection, computers: [] });
});

test("confirming a hub confirms that it leads to computers, and a hub of one's own choice does not", async () => {
  for (const [computer, isUsed] of [
    [idOf(1), true],
    [idOf(2), false],
  ] as const) {
    const { hub, kept } = testHub(["Shelf", "Desk"]);
    await flush();
    kept.write("hub.computer", idOf(1), stamp(5));
    kept.write("hub.reach", true, stamp(5));
    await hub.choose(computer);
    expect(hub.choice.state().reach).toMatchObject({ isOn: isUsed, isUsed });
  }
});

test("moves with the hub that this app used, and ends when the hub is turned off", async () => {
  const { hub, computers, kept } = await chosen("Shelf", "Desk", "Lamp");
  hub.letReach(true);
  await hub.choose(idOf(3));
  await flush();
  const next = { hub: idOf(3), on: true };
  expect(computers.map((one) => one.of("hub.reach").at(-1))).toEqual([next, next, next]);
  await hub.choose(null);
  expect(kept.get("hub.reach")?.value).toBe(false);
});

test("never switches it on again after another device ended it", async () => {
  const { hub, computers, asked, settings, kept } = await chosen("Shelf", "Desk");
  hub.letReach(true);
  await flush();
  computers[1]!.tell({ reachHere: { on: false, state: "off" } });
  await flush();
  expect(asked()[1]).toEqual([on]);
  settings.isSame = false;
  computers[1]!.disconnect();
  computers[1]!.connect();
  await flush();
  expect(asked()[1]).toEqual([on]);
  kept.write("hub.reach", false, later());
  settings.isSame = true;
  settings.look();
  await flush();
  expect(asked()[1]).toEqual([on]);
  expect(hub.choice.state().reach.isUsed).toBe(false);
});

test("says for each computer whether the hub leads to it, and offers no switch where it cannot", async () => {
  const { hub, computers, texts } = await chosen("Shelf", "Ash", "Birch", "Cedar", "Dogwood");
  hub.letReach(true);
  await flush();
  const [shelf, ash, birch, cedar, dogwood] = computers;
  shelf!.tell({ reach: { on: true, computers: [] } });
  ash!.tell({ reachHere: { on: true, state: "no-ssh", message: "No SSH server." } });
  birch!.connect([hubFeature, otherComputersFeature, savedSettingsFeature]);
  cedar!.disconnect();
  dogwood!.tell({ reachHere: { on: true, state: "unreachable", message: "It tries again." } });
  await flush();
  expect(texts()).toEqual([
    ["Ash", "It has no SSH server, so it cannot be reached like this", undefined],
    ["Birch", "Its server is too old to be reached through the hub", undefined],
    ["Cedar", "Member · Checking", true],
    ["Dogwood", "It tries again.", true],
  ]);
  shelf!.tell({ members: shelf!.hub().members!.map((one) => ({ ...one, lastAt: 42 })) });
  expect(texts()[2]).toEqual(["Cedar", "Member · Not reached now · Last heard 5m ago", true]);
  shelf!.tell({ members: [] });
  expect(texts()[2]).toEqual(["Cedar", "Not a member · Connect it and the hub to join", true]);
  shelf!.disconnect();
  expect(texts()[2]).toEqual(["Cedar", "Checking", true]);
});

test("a delivery reaches the hub without a direct connection or a route", async () => {
  const { hub, computers } = await chosen("Shelf", "Desk");
  const shelf = computers[0]!;
  computers[1]!.disconnect();
  await flush();
  shelf.tell({ members: shelf.hub().members!.map((one) => ({ ...one, lastAt: 1000 })) });
  const status = (now: number) => placesOf(idOf(1), hub.known(), hub.picture(), now)[0]!.text;
  expect(status(1001)).toBe("Member · Reached");
  expect(status(61000)).toBe("Member · Not reached now · Last heard 1m ago");
});

test("a computer left out can lead to the others when it becomes the hub", async () => {
  const { hub, asked } = await chosen("Shelf", "Desk", "Lamp");
  hub.letReach(true);
  await flush();
  hub.leaveOut(idOf(2), true);
  await flush();
  await hub.choose(idOf(2));
  await flush();
  const next = { hub: idOf(2), on: true };
  expect(asked()[1]!.at(-1)).toEqual(next);
  hub.letReach(false);
  await flush();
  hub.letReach(true);
  await flush();
  expect(asked()[1]!.at(-1)).toEqual(next);
});
