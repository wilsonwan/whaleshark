import {
  computerLinksFeature,
  computerLinksMethods,
  type ComputerLinks,
  type MethodName,
  type Params,
} from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { linkedPlaces } from "./linked-words";
import { flush } from "../test/server";
import { hubFeatures, idOf, memoryStorage, testHub, wayTo, type Computer } from "../test/hub";

const [kiln, lamp, attic] = [idOf(1), idOf(2), idOf(3)];

async function chosen(...names: string[]) {
  const all = testHub(names.length ? names : ["Kiln", "Lamp", "Attic"]);
  onTestFinished(all.quit);
  await flush();
  await all.hub.choose(kiln);
  await flush();
  const [first, second, third] = all.computers;
  return { ...all, first: first!, second: second!, third: third! };
}

/** Kiln is the hub. The agents of Lamp may use Attic. */
async function linkedPair() {
  const all = await chosen();
  await all.linked.press(lamp, "uses", true);
  await all.linked.press(attic, "takes", true);
  await flush();
  expect(ids(all.second.links().to)).toEqual([attic]);
  expect(ids(all.third.links().from)).toEqual([lamp]);
  return all;
}

const ids = (list: readonly { computer: string }[]) => list.map(({ computer }) => computer);
const methods = (computer: { linkRequests: () => { method: MethodName }[] }) =>
  computer.linkRequests().map(({ method }) => method.replace("computerLinks.", ""));

test("nothing is on or linked before the person says so", async () => {
  const { computers } = await chosen();
  expect(computers.map(methods)).toEqual([[], [], []]);
});

test("links a computer that uses to one that takes, in that direction only", async () => {
  const { first, second, third, linked } = await linkedPair();
  expect(methods(first)).toEqual([]);
  expect(third.links().to).toEqual([]);
  const [admit] = third.of("computerLinks.admit");
  expect(admit).toEqual({
    hub: kiln,
    computer: lamp,
    name: "Lamp",
    key: second.links().to[0]!.key,
  });
  expect(computerLinksMethods["computerLinks.admit"].params.safeParse(admit).success).toBe(true);
  expect(linked.picture().problems).toEqual([]);
});

test("hands on the host keys and the way of this app first", async () => {
  const { second } = await linkedPair();
  const [join] = second.of("computerLinks.join");
  expect(join).toEqual({
    hub: kiln,
    computer: attic,
    name: "Attic",
    user: "ada",
    addresses: [...wayTo(3).addresses, { address: "told.example", port: 22 }],
    hostKeys: wayTo(3).hostKeys,
  });
  expect(computerLinksMethods["computerLinks.join"].params.safeParse(join).success).toBe(true);
});

test("lets nobody in at a computer without a host key of this app", async () => {
  const all = await chosen();
  all.trusted.set(all.third.connection, { addresses: wayTo(3).addresses, hostKeys: [] });
  await all.linked.press(lamp, "uses", true);
  await all.linked.press(attic, "takes", true);
  await flush();
  expect(all.third.of("computerLinks.admit")).toEqual([]);
  expect(all.second.of("computerLinks.join")).toEqual([]);
  expect(all.linked.picture().problems).toMatchObject([
    { at: attic, problem: { message: expect.stringMatching(/no host key for Attic/) } },
  ]);
});

test("does not link computers that only say themselves that they are switched on", async () => {
  const { computers, linked } = await chosen();
  for (const one of computers) one.tellLinks({ uses: true, takes: true });
  await flush();
  expect(computers.map(methods)).toEqual([[], [], []]);

  await linked.press(lamp, "uses", true);
  await flush();
  expect(methods(computers[1]!)).toEqual(["switch"]);
  expect(computers.flatMap((one) => one.of("computerLinks.admit"))).toEqual([]);
  expect(linked.picture().confirmed.takes.size).toBe(0);
});

test("links what another device switched on once the person confirms it here", async () => {
  const { second, third, linked } = await chosen();
  second.tellLinks({ uses: true });
  third.tellLinks({ takes: true });
  await flush();
  linked.confirm(lamp, ["uses"]);
  linked.confirm(attic, ["uses", "takes"]);
  await flush();
  expect(ids(second.links().to)).toEqual([attic]);
  expect([...second.of("computerLinks.switch"), ...third.of("computerLinks.switch")]).toEqual([]);
  expect(linked.picture().confirmed.uses.has(attic)).toBe(false);
});

test("a connection that shows the id of a confirmed computer does not get its place", async () => {
  const all = await linkedPair();
  const { computers, first, second, third } = all;
  third.disconnect();
  await flush();
  const before = second.of("computerLinks.join").length;
  const summary = first.summary;
  first.summary = () => ({ ...summary(), serverId: attic });
  first.tellLinks({ takes: true });
  await flush();
  expect(all.linked.picture().confirmed.takes.has(attic)).toBe(false);
  expect(second.of("computerLinks.join")).toHaveLength(before);
  expect(computers[0]!.of("computerLinks.admit")).toEqual([]);
});

test("needs the person again after another device switched it off and on", async () => {
  const { second, third } = await linkedPair();
  third.answers["computerLinks.switch"]!({ hub: kiln, takes: false } as never);
  await flush();
  expect(second.links().to).toEqual([]);
  third.tellLinks({ takes: true });
  await flush();
  expect(third.of("computerLinks.admit")).toHaveLength(1);
  expect(third.links().from).toEqual([]);
});

test("links only while both say the hub of this app and belong to it", async () => {
  const { first, second, third, linked } = await chosen();
  first.answers["hub.admit"] = () => ({ state: "removed" });
  first.tell({ members: first.hub().members!.filter(({ computer }) => computer !== attic) });
  await linked.press(lamp, "uses", true);
  await linked.press(attic, "takes", true);
  await flush();
  expect(third.of("computerLinks.admit")).toEqual([]);

  const other = await chosen();
  other.third.tellLinks({ hub: lamp });
  await other.linked.press(lamp, "uses", true);
  await other.linked.press(attic, "takes", true);
  await flush();
  expect(methods(other.third)).toEqual([]);
  expect(second.of("computerLinks.join")).toEqual([]);
});

test("forgets what was confirmed when another hub is used", async () => {
  const { hub, computers, linked } = await linkedPair();
  await hub.choose(lamp);
  await flush();
  for (const one of computers) one.tellLinks({ uses: true, takes: true });
  await flush();
  expect(computers.flatMap((one) => one.of("computerLinks.admit"))).toHaveLength(1);
  expect(linked.picture().confirmed.uses.size + linked.picture().confirmed.takes.size).toBe(0);
});

test("remembers what was confirmed after a new start, and does not link again what is linked", async () => {
  const all = await linkedPair();
  all.quit();
  const { linked, quit } = all.appWith(all.storage);
  await flush();
  expect([...linked.picture().confirmed.takes]).toEqual([attic]);
  expect(all.third.of("computerLinks.admit")).toHaveLength(1);
  quit();
});

test("switching off tells that computer, and ends what the others have left", async () => {
  const { second, third, linked } = await linkedPair();
  await linked.press(attic, "takes", false);
  await flush();
  expect(third.of("computerLinks.switch")).toContainEqual({ hub: kiln, takes: false });
  expect(second.of("computerLinks.end")).toEqual([{ computer: attic }]);
  expect(second.links()).toMatchObject({ to: [], out: [] });
  expect(linked.picture().off).toEqual([]);
});

test("ending one direction leaves the other one linked", async () => {
  const { second, third, linked } = await linkedPair();
  await linked.press(attic, "uses", true);
  await linked.press(lamp, "takes", true);
  await flush();
  expect(ids(third.links().to)).toEqual([lamp]);
  await linked.press(attic, "takes", false);
  await flush();
  expect(second.links().to).toEqual([]);
  expect(ids(third.links().to)).toEqual([lamp]);
  expect(ids(second.links().from)).toEqual([attic]);
  expect(second.links().from[0]!.key).toBe(third.links().to[0]!.key);
});

test("ends a use that the using computer does not have on any more", async () => {
  const { second, third } = await linkedPair();
  second.tellLinks({ uses: false, to: [] });
  await flush();
  expect(third.of("computerLinks.end")).toEqual([{ computer: lamp }]);
});

test("switching off a computer that is away ends it everywhere else, and tells it first when it is back", async () => {
  const { second, third, linked } = await linkedPair();
  third.disconnect();
  await flush();
  await linked.press(attic, "takes", false);
  await flush();
  expect(second.of("computerLinks.end")).toEqual([{ computer: attic, out: true }]);
  expect(linked.picture().confirmed.takes.has(attic)).toBe(false);
  expect(linked.picture().off).toEqual([{ computer: attic, hub: kiln, uses: false, takes: true }]);

  const before = third.linkRequests().length;
  third.connect();
  await flush();
  expect(third.linkRequests()[before]).toEqual({
    method: "computerLinks.switch",
    params: { hub: kiln, takes: false },
  });
  expect(third.links().takes).toBe(false);
  expect(linked.picture().off).toEqual([]);
  expect(second.links()).toMatchObject({ to: [], out: [attic] });
});

test("remembers after a new start what a computer that is away has to switch off", async () => {
  const all = await linkedPair();
  all.third.disconnect();
  await flush();
  await all.linked.press(attic, "takes", false);
  all.quit();
  const { quit } = all.appWith(all.storage);
  all.third.connect();
  await flush();
  expect(all.third.links().takes).toBe(false);
  quit();
});

test("ends the link of another computer that was away too", async () => {
  const { second, third, linked } = await linkedPair();
  second.disconnect();
  third.disconnect();
  await flush();
  await linked.press(attic, "takes", false);
  await flush();
  second.connect();
  await flush();
  expect(second.of("computerLinks.end")).toEqual([{ computer: attic, out: true }]);
});

test("a computer that stays on after it was switched off gets no work any more", async () => {
  const { second, third, linked } = await linkedPair();
  third.answers["computerLinks.switch"] = () => ({});
  await linked.press(attic, "takes", false);
  await flush();
  expect(second.links()).toMatchObject({ to: [], out: [attic] });
  expect(linked.picture().refusals.get(attic)?.message).toMatch(/did not switch this off/);
  expect(third.of("computerLinks.admit")).toHaveLength(1);
});

test("an app with an older state never switches on or allows again", async () => {
  const all = await linkedPair();
  const older = memoryStorage();
  for (const key of ["whaleshark.hub", "whaleshark.linked-computers"])
    older.setItem(key, all.storage.getItem(key)!);
  all.third.disconnect();
  await flush();
  await all.linked.press(attic, "takes", false);
  await flush();
  all.quit();

  const { quit } = all.appWith(older);
  onTestFinished(quit);
  await flush();
  const before = all.computers.map((one) => one.linkRequests().length);
  all.third.connect();
  await flush();
  expect(ids(all.second.links().to)).toEqual([]);
  expect(all.second.links().out).toEqual([attic]);
  const since = all.computers.flatMap((one, index) => one.linkRequests().slice(before[index]));
  expect(since.map(({ method }) => method)).not.toContain("computerLinks.allow");
  expect(since.map(({ method }) => method)).not.toContain("computerLinks.switch");
  expect(since.map(({ method }) => method)).not.toContain("computerLinks.admit");
});

test("pressing it on allows it everywhere before it switches on and links", async () => {
  const { second, third, linked } = await linkedPair();
  third.disconnect();
  await flush();
  await linked.press(attic, "takes", false);
  third.connect();
  await flush();
  third.tellLinks({ out: [kiln] });
  const before = third.linkRequests().length;
  await linked.press(attic, "takes", true);
  await flush();
  expect(second.of("computerLinks.allow")).toEqual([{ computer: attic }]);
  expect(methods(third).slice(before)).toEqual(["allow", "switch", "admit"]);
  expect(third.links().out).toEqual([]);
  expect(ids(second.links().to)).toEqual([attic]);
});

test("switching off while it switches on ends with off", async () => {
  const { second, third, linked } = await chosen();
  await linked.press(lamp, "uses", true);
  second.tellLinks({ out: [attic] });
  const on = linked.press(attic, "takes", true);
  await linked.press(attic, "takes", false);
  await on;
  await flush();
  expect(third.links().takes).toBe(false);
  expect(third.of("computerLinks.switch")).toEqual([{ hub: kiln, takes: false }]);
  expect(linked.picture().confirmed.takes.size).toBe(0);
});

test("a computer that is away cannot be switched on", async () => {
  const { third, linked } = await chosen();
  third.disconnect();
  await flush();
  await linked.press(attic, "takes", true);
  third.connect();
  await flush();
  expect(methods(third)).toEqual([]);
  expect(linked.picture().confirmed.takes.size).toBe(0);
});

test("a switch that is refused is not confirmed", async () => {
  const { third, linked } = await chosen();
  delete third.answers["computerLinks.switch"];
  await linked.press(attic, "takes", true);
  expect(linked.picture().refusals.get(attic)).toBeDefined();
  expect(linked.picture().confirmed.takes.size).toBe(0);
  third.tellLinks({ takes: true });
  await flush();
  expect(linked.picture().confirmed.takes.size).toBe(0);
});

test("removing a computer from the hub ends its links at the others and at itself", async () => {
  const { hub, second, third, linked } = await linkedPair();
  await hub.remove({ computer: attic, name: "Attic" });
  await flush();
  expect(second.links().to).toEqual([]);
  expect(third.links().from).toEqual([]);
  expect(linked.picture().confirmed.takes.size).toBe(0);
});

const failed = {
  state: "failed",
  message: "No SSH server is running on Attic.",
  command: "sudo systemctl enable --now ssh",
};

test("tries a failed link once for each pair of connections, and when the person says so", async () => {
  const { second, third, linked } = await chosen();
  const admit = third.answers["computerLinks.admit"]!;
  third.answers["computerLinks.admit"] = () => failed;
  await linked.press(lamp, "uses", true);
  await linked.press(attic, "takes", true);
  await flush();
  third.tellLinks({});
  await flush();
  expect(third.of("computerLinks.admit")).toHaveLength(1);
  const pair = { uses: lamp, takes: attic };
  const { message, command } = failed;
  expect(linked.picture().problems).toEqual([{ pair, at: attic, problem: { message, command } }]);
  second.connect();
  await flush();
  expect(third.of("computerLinks.admit")).toHaveLength(2);
  third.answers["computerLinks.admit"] = admit;
  linked.retry([pair]);
  await flush();
  expect(ids(second.links().to)).toEqual([attic]);
  expect(linked.picture().problems).toEqual([]);
});

/** The line of Lamp to Attic stands like this from now on. */
const stands = (second: Computer, state: ComputerLinks["to"][number]["state"]) =>
  second.tellLinks({ to: second.links().to.map((to) => ({ ...to, state })) });

test.each(["unreachable", "other-key"] as const)(
  "tells the way again, once for each pair of connections, while a linked computer is %s",
  async (state) => {
    const { second, third, trusted } = await linkedPair();
    const { key } = second.links().to[0]!;
    second.answers["computerLinks.join"] = () => ({});
    stands(second, state);
    await flush();
    expect(second.of("computerLinks.join")).toHaveLength(1);

    const way = { ...wayTo(3), addresses: [{ address: "192.0.2.99", port: 22 }] };
    trusted.set(third.connection, way);
    third.connect();
    await flush();
    const joins = second.of("computerLinks.join") as Params<"computerLinks.join">[];
    expect(joins).toHaveLength(2);
    expect(joins[1]!.addresses).toContainEqual(way.addresses[0]);
    expect(second.links().to[0]!.key).toBe(key);

    second.tellLinks({});
    await flush();
    expect(second.of("computerLinks.join")).toHaveLength(2);
  },
);

test("leaves a line alone that opens again while the app asks", async () => {
  const { second, third, linked } = await linkedPair();
  const admit = third.answers["computerLinks.admit"]!;
  third.answers["computerLinks.admit"] = (params) => {
    stands(second, "open");
    return admit(params);
  };
  stands(second, "unreachable");
  third.connect();
  await flush();
  expect(third.of("computerLinks.admit")).toHaveLength(2);
  expect(second.of("computerLinks.join")).toHaveLength(1);
  expect(linked.picture().problems).toEqual([]);
});

test("waits as long as the computer says, and not after it is switched off", async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const all = testHub(["Kiln", "Lamp", "Attic"]);
  onTestFinished(all.quit);
  const settle = () => vi.advanceTimersByTimeAsync(0);
  await settle();
  await all.hub.choose(kiln);
  await settle();
  const { linked } = all;
  const third = all.computers[2]!;
  third.answers["computerLinks.admit"] = () => ({ ...failed, waitMs: 1000 });
  await linked.press(lamp, "uses", true);
  await linked.press(attic, "takes", true);
  await settle();
  expect(linked.picture().waiting).toEqual([{ uses: lamp, takes: attic }]);
  expect(linked.picture().problems).toEqual([]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(third.of("computerLinks.admit")).toHaveLength(2);
  await linked.press(lamp, "uses", false);
  await vi.advanceTimersByTimeAsync(5000);
  expect(third.of("computerLinks.admit")).toHaveLength(2);
  expect(linked.picture().waiting).toEqual([]);
});

test("asks a server without the feature nothing", async () => {
  const { third, linked } = await chosen();
  third.connect(hubFeatures.filter((feature) => feature !== computerLinksFeature));
  await flush();
  const before = third.of("computerLinks.subscribe").length;
  await linked.press(attic, "takes", true);
  await linked.press(lamp, "uses", true);
  await flush();
  expect(linked.picture().old).toEqual(new Set([attic]));
  expect(methods(third)).toEqual([]);
  expect(third.of("computerLinks.subscribe")).toHaveLength(before);
});

test("reads the switches again when an older server reports only the hub change", async () => {
  const all = testHub(["Kiln", "Lamp"]);
  onTestFinished(all.quit);
  await flush();
  for (const one of all.computers) {
    one.hears = (hub) => {
      one.answers["computerLinks.subscribe"] = () => ({ ...one.links(), hub });
      one.tell({ hub });
    };
  }
  await all.hub.choose(kiln);
  await flush();
  for (const one of all.computers) {
    expect(all.linked.picture().states.get(one.id)?.hub).toBe(kiln);
    expect(one.of("computerLinks.subscribe")).toHaveLength(2);
  }
  const places = linkedPlaces(
    kiln,
    "Kiln",
    [{ computer: lamp, name: "Lamp" }],
    all.hub.picture(),
    all.linked.picture(),
  );
  expect(places).toHaveLength(2);
  for (const place of places)
    expect(place.switches).toMatchObject({ uses: { canChange: true }, takes: { canChange: true } });
});

test("a comparison cannot use a stale link or change work settings that are no longer available", async () => {
  const { second, linked } = await chosen();
  second.tellLinks({ uses: true, shares: true, takes: false, turn: "normal" });
  const state = () => linked.picture().states.get(lamp)!;
  const before = state();
  second.tellLinks({ uses: false });
  await linked.copySetting(lamp, before, { shares: false });
  await linked.copySetting(lamp, state(), { turn: "less" });
  second.tellLinks({ takes: true, turn: "never" });
  await linked.copySetting(lamp, state(), { atOnce: 7 });
  second.tellLinks({ turn: "normal", atOnce: { bySize: 4 } });
  await linked.copySetting(lamp, state(), { atOnce: 4 });
  const connected = state();
  second.disconnect();
  await linked.copySetting(lamp, connected, { atOnce: 7 });
  second.connect();
  await flush();
  second.tellLinks({ hub: attic });
  await linked.copySetting(lamp, state(), { atOnce: 7 });
  expect(second.of("computerLinks.switch")).toEqual([]);
});
