import { spawn } from "node:child_process";
import { once } from "node:events";
import { connect, type Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { platformFor } from "../platform";
import type { ConnectFailure } from "../server-state";
import { AskpassServer, type Lead } from "./askpass-server";
import { sshCarrier } from "./carrier";
import { sshArguments, sshEnvironment } from "./command";
import { HubWays } from "./hub-ways";
import { entry, fakeSpawn, helper, temporaryFolder } from "./test-support";

const lamp = "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10";
const desk = "2f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10";
const askpass = {
  program: "/run/ws/askpass",
  socket: "/run/ws/askpass.sock",
  token: "a".repeat(64),
};
const byHub = "ProxyCommand='/run/ws/askpass' lead stream";
const noAnswer = "ssh: connect to host build port 22: Connection timed out\n";

describe("which way an attempt takes", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const settle = () => vi.advanceTimersByTimeAsync(0);

  function setup() {
    const { spawn: fake, spawned } = fakeSpawn();
    const state = { leads: true, ledTo: [] as string[] };
    const ended = vi.fn();
    const hint = vi.fn(async () => "Tailscale is off here.");
    const open = sshCarrier({
      entry: () => ({ ...entry, serverId: lamp }),
      openssh: async () => ({ ok: true }),
      control: (id) => ({ ok: true, path: `/run/ws/${id}.ctl` }),
      hint,
      spawn: fake,
      env: {},
      log: () => {},
      hubWays: {
        leadsTo: (computer): computer is string => state.leads && computer === lamp,
        open: (): Lead | undefined => (state.leads ? { askpass, end: ended } : undefined),
        get ledTo() {
          return state.ledTo;
        },
      },
    });
    const failures: ConnectFailure[] = [];
    const connected = vi.fn();
    const attempt = async () => {
      const carrier = open({
        connected,
        failed: (failure) => failures.push(failure),
        data: () => {},
        closed: () => {},
      });
      await settle();
      return carrier;
    };
    const last = () => spawned.at(-1)!;
    const ends = async (text: string, code = 255) => {
      last().child.err(text);
      last().child.end(code);
      await settle();
    };
    const seconds = () => last().args.find((arg) => arg.startsWith("ConnectTimeout="));
    return { attempt, last, ends, seconds, spawned, failures, connected, state, ended, hint, open };
  }

  test("goes through the hub only after nothing answered at the address, in the same attempt", async () => {
    const t = setup();
    const carrier = await t.attempt();
    expect(t.last().args.join(" ")).not.toContain("ProxyCommand");
    expect(t.seconds()).toBe("ConnectTimeout=4");
    await t.ends(noAnswer);
    expect(t.failures).toEqual([]);
    expect(t.last().args).toContain(byHub);
    expect(t.last().args).toContain("StrictHostKeyChecking=yes");
    expect(t.last().options.env).toMatchObject({
      WHALESHARK_LEAD_SOCKET: askpass.socket,
      WHALESHARK_LEAD_TOKEN: askpass.token,
    });
    t.last().child.out("WHALESHARK-ATTACH 1 ok\n");
    expect(t.connected).toHaveBeenCalledTimes(1);
    expect(carrier.isThroughHub).toBe(true);
    t.last().child.end(0);
    await t.attempt();
    expect(t.spawned).toHaveLength(3);
    expect(t.last().args.join(" ")).not.toContain("ProxyCommand");
    expect(t.ended).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["Permission denied (publickey).\n", "auth"],
    ["Host key verification failed.\n", "host-key-unknown"],
    ["REMOTE HOST IDENTIFICATION HAS CHANGED!\n", "host-key-changed"],
  ])(
    "an answer of the computer itself is never followed by another way: %s",
    async (text, reason) => {
      const direct = setup();
      await direct.attempt();
      await direct.ends(text);
      expect(direct.spawned).toHaveLength(1);
      expect(direct.failures[0]!.outcome).toMatchObject({ state: "needs-person", reason });
      const through = setup();
      await through.attempt();
      await through.ends(noAnswer);
      await through.ends(text);
      expect(through.spawned).toHaveLength(2);
      expect(through.failures[0]!.outcome).toMatchObject({ state: "needs-person", reason });
    },
  );

  test("a hub that does not help leaves the reason, and the next attempt waits longer for the address", async () => {
    const t = setup();
    await t.attempt();
    await t.ends(noAnswer);
    expect(t.hint).not.toHaveBeenCalled();
    await t.ends("Connection closed by UNKNOWN port 65535\n");
    expect(t.failures).toEqual([
      {
        message: "Connection timed out\nTailscale is off here.",
        outcome: { state: "unavailable", message: "Connection timed out\nTailscale is off here." },
      },
    ]);
    await t.attempt();
    expect(t.seconds()).toBe("ConnectTimeout=15");
    await t.ends(noAnswer);
    t.last().child.out("WHALESHARK-ATTACH 1 not-running\n");
    expect(t.failures).toHaveLength(2);
    await t.attempt();
    expect(t.seconds()).toBe("ConnectTimeout=4");
  });

  test("without a way through the hub everything is as before", async () => {
    const t = setup();
    t.state.leads = false;
    await t.attempt();
    expect(t.seconds()).toBe("ConnectTimeout=15");
    await t.ends(noAnswer);
    expect(t.spawned).toHaveLength(1);
    expect(t.failures).toHaveLength(1);
  });

  test("while the hub is not connected yet, only the first attempt hurries to a computer it led to", async () => {
    const t = setup();
    Object.assign(t.state, { leads: false, ledTo: [lamp] });
    await t.attempt();
    expect(t.seconds()).toBe("ConnectTimeout=4");
    await t.ends(noAnswer);
    expect(t.failures).toHaveLength(1);
    await t.attempt();
    expect(t.seconds()).toBe("ConnectTimeout=15");
    t.last().child.out("WHALESHARK-ATTACH 1 ok\n");
    t.last().child.end(0);
    await t.attempt();
    expect(t.seconds()).toBe("ConnectTimeout=4");
    t.state.leads = true;
    await t.ends(noAnswer);
    expect(t.last().args).toContain(byHub);
  });

  test("a hub that is gone by then leaves the reason too", async () => {
    const t = setup();
    await t.attempt();
    t.last().child.err(noAnswer);
    const leads = [true, false];
    Object.defineProperty(t.state, "leads", { get: () => leads.shift() ?? false });
    t.last().child.end(255);
    await settle();
    expect(t.spawned).toHaveLength(1);
    expect(t.failures).toHaveLength(1);
  });

  test("a close between the two ways starts no second ssh", async () => {
    const t = setup();
    const carrier = await t.attempt();
    t.last().child.err(noAnswer);
    t.last().child.end(255);
    carrier.close();
    await settle();
    expect(t.spawned).toHaveLength(1);
    await t.attempt();
    expect(t.spawned).toHaveLength(2);
  });

  test("a setup command beside no link takes the way of the last attempt", async () => {
    const t = setup();
    const args = () =>
      t.open.setup(async (deps, live) => {
        const opened = await deps.transport.open("setup", {
          kind: "background",
          person: false,
          shared: live,
        });
        if (opened.ok) opened.start();
        const { child, args: given } = t.last();
        child.end(0);
        return given.join(" ");
      });
    await t.attempt();
    await t.ends(noAnswer);
    t.last().child.out("WHALESHARK-ATTACH 1 not-installed\n");
    t.last().child.end(0);
    expect(await args()).toContain(byHub);
    t.state.leads = false;
    expect(await args()).not.toContain("ProxyCommand");
  });
});

test("on Windows the helper is quoted for its path, and the environment holds only this way", () => {
  const windows = platformFor("win32");
  const program = "C:\\Program Files\\100%\\whaleshark-askpass.exe";
  const command = sshArguments(entry, undefined, {
    platform: windows,
    lead: { ...askpass, program },
  });
  expect(command.ok && command.args[1]).toBe(
    'ProxyCommand="C:\\Program Files\\100%%\\whaleshark-askpass.exe" lead stream',
  );
  const env = sshEnvironment({ Whaleshark_Lead_Token: "old" }, undefined, windows);
  expect(env).toEqual({ SSH_ASKPASS_REQUIRE: "never" });
});

test("uses only the ways that the page names, and tells which are new", () => {
  const openComputer = vi.fn();
  const prompts = { lead: vi.fn() };
  const ways = new HubWays({
    prompts,
    log: () => {},
    connection: (machine) => (machine === "hub" ? { openComputer } : undefined),
  });
  expect(ways.leadsTo(lamp)).toBe(false);
  expect(ways.use({ hub: "hub", computers: [lamp, "no id"] })).toEqual([lamp]);
  expect([lamp, desk, undefined].map((one) => ways.leadsTo(one))).toEqual([true, false, false]);
  expect(ways.use({ hub: "hub", computers: [lamp, desk] })).toEqual([desk]);
  expect(ways.use({ hub: "gone", computers: [lamp] })).toEqual([lamp]);
  expect(ways.leadsTo(lamp)).toBe(false);
  for (const wrong of [null, "hub", { hub: "hub" }, { hub: 1, computers: [lamp] }]) {
    expect(ways.use(wrong)).toEqual([]);
    expect(ways.leadsTo(lamp)).toBe(false);
  }
  expect(ways.open(lamp)).toBeUndefined();
  ways.use({ hub: "hub", computers: [lamp] });
  ways.use({ hub: "hub", computers: [] });
  expect(ways.leadsTo(lamp)).toBe(false);
  expect(ways.ledTo).toEqual([lamp]);
  ways.use(null);
  expect(ways.ledTo).toEqual([]);
  expect(prompts.lead).not.toHaveBeenCalled();
});

describe("the helper that ssh runs", () => {
  let folder: string;
  let remove: () => Promise<void>;
  let prompts: AskpassServer;
  beforeEach(async () => {
    ({ path: folder, remove } = await temporaryFolder());
    prompts = new AskpassServer();
    expect(await prompts.listen(folder, process.execPath, helper)).toBe(true);
  });
  afterEach(async () => {
    prompts.close();
    await remove();
  });

  function run({ askpass: way }: Lead) {
    const child = spawn(way.program, ["lead", "stream"], {
      env: sshEnvironment({}, undefined, undefined, way),
    });
    const got: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => got.push(chunk));
    child.stdin.on("error", () => {});
    const closed = once(child, "close").then(([code]) => code as number);
    return { child, closed, got: () => Buffer.concat(got) };
  }

  test("carries every byte both ways, for one ssh only", async () => {
    let socket: Socket | undefined;
    const way = prompts.lead((given) => {
      socket = given;
      given.pipe(given);
    })!;
    const bytes = Buffer.from(Array.from({ length: 70_000 }, (_, index) => index % 256));
    const first = run(way);
    first.child.stdin.write(bytes);
    await vi.waitUntil(() => first.got().length === bytes.length, { timeout: 10_000 });
    expect(first.got()).toEqual(bytes);
    const second = run(way);
    await second.closed;
    expect(second.got()).toHaveLength(0);
    socket!.destroy();
    expect(await first.closed).toBe(0);
  });

  test("a way that ended, or a wrong word, leads nowhere", async () => {
    const start = vi.fn();
    const way = prompts.lead(start)!;
    way.end();
    await run(way).closed;
    const live = prompts.lead(start)!;
    const socket = connect(live.askpass.socket);
    socket.write(JSON.stringify({ token: live.askpass.token, lead: true, to: "x" }) + "\n");
    await once(socket, "close");
    expect(start).not.toHaveBeenCalled();
    prompts.close();
    expect(prompts.lead(start)).toBeUndefined();
  });
});
