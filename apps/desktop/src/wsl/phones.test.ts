import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { connect, createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import type { ForwardEndpoint, ForwardHandle, Params } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { temporaryFolder } from "../ssh/test-support";
import type { DoorAddress } from "./door-addresses";
import type { FirewallFacts } from "./firewall";
import { LinuxPhones } from "./phones";
import {
  installPhoneSshScript,
  noSuchUser,
  portTaken,
  removePhoneSshScript,
  userNameScript,
} from "./phone-ssh";
import { ids } from "./test-support";

let folder: string;
let remove: () => Promise<void>;
let closing: (() => void)[] = [];
beforeEach(async () => {
  ({ path: folder, remove } = await temporaryFolder());
});
afterEach(async () => {
  for (const close of closing.splice(0)) close();
  await remove();
});

type State = Parameters<Parameters<Options["connection"]["onStateChange"]>[0]>[0];
type Options = ConstructorParameters<typeof LinuxPhones>[0];
const connected = { state: "connected", connection: 1 } as State;
const offline = { state: "offline" } as unknown as State;
const lan = { address: "127.0.0.1", adapter: "WLAN", tailnet: false };
const tailscale = { address: "100.101.102.103", adapter: "Tailscale", tailnet: true };

async function freePort(): Promise<number> {
  const server = createServer().listen(0, "0.0.0.0");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

/** Says hello as an SSH server does, and then waits. */
function greets(endpoint: ForwardEndpoint): void {
  endpoint.write(Buffer.from("SSH-2.0-OpenSSH_10.0\r\n"), () => {});
}

/** A server that says how many phones it lets in, a Linux that runs no script, and a firewall. */
async function fixture({ count = 0, port = 0 } = {}) {
  const at = port || (await freePort());
  const did: string[] = [];
  const answers: Partial<Record<string, { exitCode: number; output?: string }>> = {};
  const logs: string[] = [];
  const subscribed = vi.fn();
  const doors: Params<"computers.door">["door"][] = [];
  const opened: ForwardEndpoint[] = [];
  const world = {
    count,
    state: connected,
    older: false,
    silent: false,
    addresses: [lan] as DoorAddress[],
    chosen: ids.ubuntu,
    says: "done" as "done" | "refused" | "failed",
    facts: {
      networks: { WLAN: "private" },
      rules: { private: false, tailnet: false, public: false, organisation: false },
      earlier: [],
      blocked: false,
      heeds: "yes",
      others: [],
    } as FirewallFacts | undefined,
  };
  let changed = (_: State) => {};
  let counted = (_: number) => {};
  const connection: Options["connection"] = {
    get state() {
      return world.state;
    },
    get openPhones() {
      if (world.older || world.state.state !== "connected") return undefined;
      return (endpoint: ForwardEndpoint): ForwardHandle => {
        opened.push(endpoint);
        const result = Promise.resolve(world.silent ? "connect_failed" : "ok") as Promise<"ok">;
        if (!world.silent) void result.then(() => greets(endpoint));
        return { result, reset: () => endpoint.destroy() };
      };
    },
    onStateChange: (listener) => {
      changed = listener;
      return () => {};
    },
    onPhones: (listener) => {
      counted = listener;
      return () => {};
    },
    request: async (method, params) => {
      if (method === "phones.subscribe") {
        const failure = subscribed();
        if (failure === "timeout")
          return { outcome: "failure", reason: "timeout", machine: "local" } as const;
        if (failure === "unknown_method")
          return {
            outcome: "error",
            code: "unknown_method",
            machine: "local",
            connection: 2,
            message: "Unknown method.",
          } as const;
      }
      if (method === "computers.door") doors.push((params as Params<"computers.door">).door);
      return {
        outcome: "result",
        result: { phones: Array.from({ length: world.count }) },
      } as unknown as Awaited<ReturnType<Options["connection"]["request"]>>;
    },
  };
  const names = {
    [userNameScript]: "name",
    [installPhoneSshScript]: "install",
    [removePhoneSshScript]: "remove",
  };
  const linux: Options["linux"] = {
    get state() {
      return { systems: [], chosen: world.chosen };
    },
    run: async (script, { input, root }) => {
      const name = names[script]!;
      expect(root ?? false).toBe(name !== "name");
      expect(input).toBe(name === "install" ? "sam\n" : undefined);
      did.push(name);
      const { exitCode, output = "WHALESHARK-USER sam\n" } = answers[name] ?? { exitCode: 0 };
      return { kind: "done", output: `hello\n${output}`, exitCode };
    },
  };
  const phones = new LinuxPhones({
    linux,
    connection,
    firewall: {
      read: async () => world.facts,
      allow: async ({ networks, unblock }) => {
        did.push(["ask", ...networks, ...(unblock ? ["unblock"] : [])].join(" "));
        if (world.says === "done" && world.facts)
          world.facts = {
            ...world.facts,
            rules: {
              private: true,
              tailnet: true,
              public: networks.includes("public"),
              organisation: networks.includes("organisation"),
            },
            blocked: world.facts.blocked && !unblock,
          };
        return world.says;
      },
    },
    program: "Whaleshark.exe",
    folder,
    log: (line) => logs.push(line),
    port: at,
    addresses: () => world.addresses,
  });
  closing.push(() => phones.close());
  const steps: unknown[] = [];
  phones.onChange(({ step }) => {
    if (step && step !== steps.at(-1)) steps.push(step);
  });
  return {
    world,
    did,
    answers,
    logs,
    doors,
    opened,
    steps,
    phones,
    port: at,
    subscribed,
    changed,
    become: (state: State) => {
      world.state = state;
      changed(state);
    },
    letIn: (now: number) => {
      world.count = now;
      counted(now);
    },
    open: () => vi.waitFor(() => expect(phones.state.open).toBe(true)),
    shut: () => vi.waitFor(() => expect(phones.state.open).toBe(false)),
    message: async () => {
      const reply = await phones.prepare();
      return "message" in reply ? reply.message : "a door";
    },
  };
}

const kept = () =>
  existsSync(join(folder, "linux-phones.json"))
    ? (JSON.parse(readFileSync(join(folder, "linux-phones.json"), "utf8")) as object)
    : undefined;

/** Whether something listens there. */
const listens = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

test("an unexpected drop shuts the door and the first reconnect advertises it once", async () => {
  const { phones, letIn, changed, become, doors, open, subscribed, port } = await fixture();
  await phones.prepare();
  letIn(1);
  phones.done();
  await open();
  changed(offline);
  expect(phones.state.open).toBe(false);
  doors.length = 0;
  const next = { state: "connected", connection: 2 } as State;
  become(next);
  changed(next);
  await open();
  expect(subscribed).toHaveBeenCalledTimes(2);
  expect(doors).toEqual([{ port, addresses: ["127.0.0.1"] }]);
});

test("tells the server in Linux where other devices reach it, only while the door is in use", async () => {
  const { phones, doors, letIn, port, shut } = await fixture();
  await phones.prepare();
  const door = { port, addresses: ["127.0.0.1"] };
  expect(doors.at(-1)).toEqual(door);
  letIn(1);
  phones.done();
  await vi.waitFor(() => expect(phones.state).toEqual({ open: true }));
  expect(doors).toEqual([null, door]);
  letIn(0);
  await shut();
  await vi.waitFor(() => expect(doors.at(-1)).toBeNull());
});

test("asks Windows, prepares Linux, and has the door open for a code and for phones", async () => {
  const { phones, did, letIn, port, steps, open, shut } = await fixture();
  expect(await phones.needs()).toEqual({ permission: true });
  expect(await listens(port)).toBe(false);
  expect(await phones.prepare()).toEqual({
    door: { port, addresses: [{ address: "127.0.0.1", tailnet: false }] },
  });
  expect(did).toEqual(["ask", "name", "install"]);
  expect(steps).toEqual(["permission", "linux", "check"]);
  await open();
  expect(await phones.needs()).toEqual({ permission: false });
  letIn(1);
  phones.done();
  await vi.waitFor(() => expect(phones.state).toEqual({ open: true }));
  letIn(0);
  await shut();
  expect(await listens(port)).toBe(false);
  await vi.waitFor(() => expect(kept()).toEqual({ systems: [] }));
  expect(did).toEqual(["ask", "name", "install", "remove"]);
});

test("without the rule the door does not open, whatever the reason", async () => {
  const { world, message, phones, port, did } = await fixture();
  const stays = async (text: RegExp) => {
    expect(await message()).toMatch(text);
    expect(await listens(port)).toBe(false);
    expect(phones.state.open).toBe(false);
  };
  world.says = "refused";
  await stays(/did not get permission.*press Yes/i);
  world.says = "failed";
  await stays(/did not add the rule/);
  const facts = world.facts!;
  world.facts = { ...facts, heeds: "organisation" };
  await stays(/people who manage this computer/);
  expect(await phones.needs()).toHaveProperty("message");
  world.facts = { ...facts, heeds: "nothing-comes-in" };
  await stays(/block all incoming/);
  world.facts = undefined;
  await stays(/did not say/);
  expect(did).toEqual(["ask", "ask"]);
  expect(kept()).toBeUndefined();
});

test("closes the door and says so when the rule is gone, and opens it again with the rule", async () => {
  const { world, phones, letIn, become, open, shut, port } = await fixture();
  await phones.prepare();
  letIn(1);
  phones.done();
  await open();
  const facts = world.facts!;
  world.facts = undefined;
  letIn(1);
  await vi.waitFor(() => expect(phones.state).toEqual({ open: true }));
  world.facts = { ...facts, blocked: true };
  letIn(1);
  await shut();
  expect(phones.state.problem).toMatch(/no longer lets phones in/);
  expect(await listens(port)).toBe(false);
  world.facts = facts;
  letIn(2);
  await open();
  expect(phones.state.problem).toBeUndefined();
  become(offline);
  await shut();
  become(connected);
  await open();
});

const none = { private: false, tailnet: false, public: false, organisation: false };
const wasIn = { rules: none, earlier: ["private", "tailnet", "public"] } as const;

test("after an update, one yes lets phones in as before", async () => {
  const { world, phones, letIn, shut, open, did } = await fixture();
  await phones.prepare();
  letIn(1);
  phones.done();
  world.facts = { ...world.facts!, ...wasIn };
  letIn(1);
  await shut();
  const renew = { networks: ["public"], later: false };
  await vi.waitFor(() => expect(phones.state.renew).toEqual(renew));
  expect(phones.state.problem).toMatch(/until Windows allows the new version/);
  world.says = "refused";
  expect(await phones.renew()).toMatchObject({
    ok: false,
    message: expect.stringMatching(/press Yes/) as string,
  });
  expect(phones.state).toMatchObject({ open: false, renew });
  world.says = "failed";
  expect(await phones.renew()).toMatchObject({
    ok: false,
    message: expect.stringMatching(/did not add/) as string,
  });
  phones.later();
  expect(phones.state.renew?.later).toBe(true);
  expect(kept()).toMatchObject({ later: "Whaleshark.exe", systems: [ids.ubuntu] });
  letIn(1);
  world.says = "done";
  expect(await phones.renew()).toEqual({ ok: true });
  await open();
  expect(did.at(-1)).toBe("ask public");
  expect(phones.state).toEqual({ open: true, agreed: ["public"] });
});

test("offers no renewal when more is wrong than the update", async () => {
  const { world, phones, letIn, shut, did } = await fixture();
  await phones.prepare();
  letIn(1);
  phones.done();
  const facts = { ...world.facts!, ...wasIn };
  for (const wrong of [
    { blocked: true },
    { heeds: "organisation" },
    { earlier: ["public"] },
  ] satisfies Partial<FirewallFacts>[]) {
    world.facts = { ...facts, ...wrong };
    letIn(1);
    await shut();
    await vi.waitFor(() => expect(phones.state.problem).toBeDefined());
    expect(phones.state.renew).toBeUndefined();
  }
  const asked = did.length;
  expect(await phones.renew()).toEqual({ ok: true });
  expect(did).toHaveLength(asked);
});

test("looks at the rule again on its own, and sooner when the network changes", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  closing.push(() => vi.useRealTimers());
  const { world, phones, letIn, shut, open } = await fixture();
  await phones.prepare();
  letIn(1);
  phones.done();
  await open();
  const facts = world.facts!;
  world.facts = { ...facts, rules: { ...facts.rules, private: false } };
  vi.advanceTimersByTime(4 * 60_000);
  expect(phones.state.open).toBe(true);
  vi.advanceTimersByTime(60_000);
  await shut();
  world.facts = facts;
  world.addresses = [lan, tailscale];
  vi.advanceTimersByTime(60_000);
  await open();
});

test("a network that is not private is kept out until the person agrees", async () => {
  const { world, phones, message, did, letIn } = await fixture();
  world.facts = { ...world.facts!, networks: { WLAN: "public" } };
  expect(await phones.needs()).toEqual({ permission: true, network: "public" });
  expect(await message()).toMatch(/may not connect.*Tailscale/);
  world.addresses = [{ ...lan, adapter: "Ethernet" }];
  expect(await phones.needs()).toEqual({ permission: false, network: "public" });
  world.facts = { ...world.facts, networks: { Ethernet: "organisation" } };
  expect(await phones.needs()).toEqual({ permission: false, network: "organisation" });
  expect(did.filter((what) => what.startsWith("ask"))).toEqual(["ask"]);
  expect(await phones.prepare({ network: "organisation" })).toHaveProperty("door");
  expect(did).toContain("ask organisation");
  expect(await phones.needs()).toEqual({ permission: false });
  world.facts = { ...world.facts, networks: { Ethernet: "public" } };
  expect(await phones.needs()).toEqual({ permission: false, network: "public" });
  expect(await phones.prepare({ network: "public" })).toHaveProperty("door");
  expect(did).toContain("ask public organisation");
  expect(await phones.needs()).toEqual({ permission: false });
  letIn(1);
  phones.done();
  world.facts = { ...world.facts, rules: { ...world.facts.rules, public: false } };
  letIn(1);
  await vi.waitFor(() => expect(phones.state.problem).toMatch(/cannot connect in this network/));
  expect(phones.state.open).toBe(true);
  world.addresses = [tailscale, lan];
  letIn(1);
  await vi.waitFor(() => expect(phones.state.problem).toMatch(/Over Tailscale they can/));
});

test("takes back one kind of network and keeps the rest", async () => {
  const { world, phones, did, open, letIn } = await fixture();
  world.facts = { ...world.facts!, networks: { WLAN: "public" } };
  await phones.prepare({ network: "public" });
  await phones.prepare({ network: "organisation" });
  letIn(1);
  phones.done();
  await open();
  await vi.waitFor(() => expect(phones.state.agreed).toEqual(["public", "organisation"]));
  world.says = "refused";
  expect(await phones.stopAllowing("public")).toMatchObject({ ok: false });
  expect(phones.state.agreed).toEqual(["public", "organisation"]);
  world.says = "done";
  expect(await phones.stopAllowing("public")).toEqual({ ok: true });
  expect(did.at(-1)).toBe("ask organisation");
  expect(phones.state).toMatchObject({ open: true, agreed: ["organisation"] });
  expect(phones.state.problem).toMatch(/cannot connect in this network/);
  const asked = did.length;
  expect(await phones.stopAllowing("public")).toEqual({ ok: true });
  expect(did).toHaveLength(asked);
});

test("a rule that blocks the app is turned off only when the person was told", async () => {
  const { world, phones, message, did } = await fixture();
  world.facts = { ...world.facts!, blocked: true };
  expect(await phones.needs()).toEqual({ permission: true, blocked: true });
  expect(await message()).toMatch(/has a rule that blocks Whaleshark/);
  expect(did).toEqual([]);
  expect(await phones.prepare({ unblock: true })).toHaveProperty("door");
  expect(did[0]).toBe("ask unblock");
  expect(await phones.needs()).toEqual({ permission: false });
});

test("leaves out the addresses that the rules keep out, and names another firewall", async () => {
  const { world, phones } = await fixture();
  world.addresses = [lan, { ...lan, address: "10.0.0.9", adapter: "Ethernet" }];
  world.facts = { ...world.facts!, others: ["Strong Wall"] };
  expect(await phones.prepare()).toMatchObject({
    door: { addresses: [{ address: "127.0.0.1" }] },
    note: expect.stringContaining("Strong Wall"),
  });
});

test("the door stays closed for phones that never used it, and in another Linux", async () => {
  const world = await fixture({ count: 1 });
  world.letIn(1);
  expect(await listens(world.port)).toBe(false);
  await world.phones.prepare();
  world.phones.done();
  await world.open();
  world.world.chosen = ids.debian;
  world.become(offline);
  world.become(connected);
  world.letIn(2);
  await world.shut();
  expect(await listens(world.port)).toBe(false);
  expect(world.did).not.toContain("remove");
});

test("a removal that failed is tried again at the next connection", async () => {
  const world = await fixture();
  world.answers.remove = { exitCode: 1 };
  await world.phones.prepare();
  world.phones.done();
  await vi.waitFor(() => expect(world.logs.join()).toMatch(/not removed/));
  expect(kept()).toEqual({ systems: [ids.ubuntu] });
  delete world.answers.remove;
  world.become(offline);
  world.become(connected);
  await vi.waitFor(() => expect(kept()).toEqual({ systems: [] }));
});

test("says what else is in the way", async () => {
  const { world, answers, message, logs, become, phones, port } = await fixture();
  const fails = async (text: RegExp) => {
    expect(await message()).toMatch(text);
    expect(phones.state.open).toBe(false);
  };
  answers.install = { exitCode: noSuchUser };
  await fails(/cannot sign in/);
  answers.install = { exitCode: portTaken };
  await fails(/port/);
  answers.install = { exitCode: 100, output: "E: no network" };
  await fails(/online/);
  expect(logs.join()).toContain("E: no network");
  delete answers.install;
  answers.name = { exitCode: 0, output: "nothing" };
  await fails(/cannot reach Linux/);
  delete answers.name;
  world.silent = true;
  await fails(/did not answer/);
  world.silent = false;
  const other = createServer().listen(port, "0.0.0.0");
  await once(other, "listening");
  closing.push(() => other.close());
  await fails(new RegExp(`port ${port}`));
  world.addresses = [];
  await fails(/no network/);
  world.older = true;
  await fails(/older/);
  become(offline);
  await fails(/not connected/);
});

test("carries a connection both ways, and ends it when the door closes", async () => {
  const { phones, opened, become, port } = await fixture();
  await phones.prepare();
  const socket = connect(port, "127.0.0.1");
  closing.push(() => socket.destroy());
  const [hello] = (await once(socket, "data")) as [Buffer];
  expect(hello.toString()).toMatch(/^SSH-2\.0-/);
  socket.write("to Linux");
  const read = await new Promise<Uint8Array | null>((done) => opened.at(-1)!.read(100, done));
  expect(Buffer.from(read!).toString()).toBe("to Linux");
  const ended = once(socket, "close");
  become(offline);
  await ended;
});

test.each(["retry", "disconnect", "close", "unknown_method"])(
  "a failed phone subscription handles %s",
  async (action) => {
    const { phones, become, subscribed, open, world } = await fixture();
    await phones.prepare();
    phones.done();
    become(offline);
    world.count = 1;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    closing.push(() => vi.useRealTimers());
    subscribed.mockReturnValueOnce(action === "unknown_method" ? action : "timeout");
    become({ state: "connected", connection: 2 } as State);
    await vi.advanceTimersByTimeAsync(0);
    expect(subscribed).toHaveBeenCalledTimes(2);
    if (action === "close") phones.close();
    if (action === "disconnect") become(offline);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(subscribed).toHaveBeenCalledTimes(action === "retry" ? 3 : 2);
    if (action === "retry") await open();
  },
);
