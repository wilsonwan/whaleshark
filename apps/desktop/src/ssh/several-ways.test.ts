import type { HostKey } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { platformFor, type Platform } from "../platform";
import type { ConnectFailure } from "../server-state";
import type { AskpassServer } from "./askpass-server";
import { directSeconds, sshCarrier } from "./carrier";
import type { MachineEntry } from "./entry";
import { aheadMs } from "./race";
import { entry, fakeSpawn } from "./test-support";
import type { LearnedWay } from "../../../../packages/ways/src/ways";

const server = "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10";
const key: HostKey = { type: "ssh-ed25519", encoded: "AAAA" };
const local: LearnedWay = { address: "192.168.1.5", port: 22 };
const tailnet: LearnedWay = { address: "100.101.1.5", port: 2222 };
const noAnswer = "ssh: connect to host build port 22: Connection timed out\n";
const otherKey = "Host key verification failed.\n";
const denied = "Permission denied (publickey).\n";
const ok = "WHALESHARK-ATTACH 1 ok\n";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
const settle = () => vi.advanceTimersByTimeAsync(0);

function setup(
  options: {
    entry?: Partial<MachineEntry>;
    known?: HostKey[];
    hub?: boolean;
    platform?: Platform;
  } = {},
) {
  const { spawn, spawned } = fakeSpawn();
  const machine: MachineEntry = {
    ...entry,
    user: "sam",
    identityFile: "/keys/box",
    serverId: server,
    ways: [tailnet, local],
    ...options.entry,
  };
  const trusted: unknown[] = [];
  const log: string[] = [];
  const begun = vi.fn();
  const askpass = { program: "/run/ws/askpass", socket: "/run/ws/a.sock", token: "a".repeat(64) };
  const open = sshCarrier({
    entry: () => machine,
    platform: options.platform,
    openssh: async () => ({ ok: true, program: "ssh" }),
    control: (id) => ({ ok: true, path: `/run/ws/${id}.ctl` }),
    hint: async () => undefined,
    spawn,
    env: {},
    log: (line) => log.push(line),
    prompts: {
      begin: () => {
        begun();
        return { askpass, banner: () => {}, end: () => {} };
      },
    } as unknown as AskpassServer,
    knownKeys: async () => options.known ?? [key],
    trustWays: (given) => {
      trusted.push(given);
      return { knownHosts: "/own/known", alias: "own" };
    },
    acceptsWay: () => true,
    hubWays: {
      leadsTo: (computer): computer is string => !!options.hub && computer === server,
      open: () => (options.hub ? { askpass, end: () => {} } : undefined),
      ledTo: [],
    },
  });
  const seen = {
    connected: 0,
    closed: 0,
    data: "",
    failures: [] as (ConnectFailure["outcome"] | undefined)[],
  };
  const attempt = async (kind: "person" | "background" = "background") => {
    const carrier = open(
      {
        connected: () => seen.connected++,
        failed: ({ outcome }) => seen.failures.push(outcome),
        data: (bytes) => (seen.data += Buffer.from(bytes).toString()),
        closed: () => seen.closed++,
      },
      kind,
    );
    await settle();
    return carrier;
  };
  const leadsTo = ({ args }: { args: string[] }) =>
    args.some((arg) => arg.includes("lead stream"))
      ? "hub"
      : (args.find((arg) => arg.startsWith("HostName="))?.slice("HostName=".length) ?? "host");
  const started = () => spawned.map(leadsTo);
  const at = (where: string) => spawned.filter((one) => leadsTo(one) === where).at(-1)!;
  const ends = async (where: string, text: string) => {
    at(where).child.err(text);
    at(where).child.end(255);
    await settle();
  };
  const ahead = () => vi.advanceTimersByTimeAsync(aheadMs);
  return { machine, open, attempt, started, at, ends, ahead, spawned, seen, trusted, log, begun };
}

describe("the order", () => {
  test("the host of the connection goes first, and has its short moment alone", async () => {
    const t = setup();
    await t.attempt();
    await vi.advanceTimersByTimeAsync(aheadMs - 1);
    expect(t.started()).toEqual(["host"]);
    t.at("host").child.out(ok);
    await t.ahead();
    expect(t.started()).toEqual(["host"]);
    expect(t.seen.connected).toBe(1);
  });

  test("the way that worked last goes first, then all others beside it", async () => {
    const t = setup({ entry: { lastWay: local } });
    await t.attempt();
    expect(t.started()).toEqual([local.address]);
    await t.ahead();
    expect(t.started()).toEqual([local.address, "host", tailnet.address]);
    expect(t.at(local.address).child.signals).toEqual([]);
  });

  test("a way that fails sooner lets the others begin at once", async () => {
    const t = setup({ entry: { lastWay: local } });
    await t.attempt();
    await t.ends(local.address, otherKey);
    expect(t.started()).toEqual([local.address, "host", tailnet.address]);
    expect(t.seen.failures).toEqual([]);
  });

  test("the hub comes last, once no other way led there", async () => {
    const t = setup({ hub: true });
    await t.attempt();
    await t.ends("host", noAnswer);
    expect(t.started()).toEqual(["host", tailnet.address, local.address]);
    expect(t.at(local.address).args).toContain(`ConnectTimeout=${directSeconds}`);
    await t.ends(local.address, otherKey);
    expect(t.started()).not.toContain("hub");
    await t.ends(tailnet.address, denied);
    expect(t.started().at(-1)).toBe("hub");
    t.at("hub").child.out(ok);
    expect(t.seen).toMatchObject({ connected: 1, failures: [] });
  });
});

describe("the first that lets this device in", () => {
  test("carries the connection, and every other ssh ends", async () => {
    const t = setup();
    const carrier = await t.attempt();
    await t.ahead();
    t.at(tailnet.address).child.out(ok, "hello");
    expect(t.seen).toMatchObject({ connected: 1, data: "hello" });
    expect(carrier).toMatchObject({ way: tailnet, server, isThroughHub: false, live: true });
    expect(t.at("host").child.signals).toEqual(["SIGTERM"]);
    expect(t.at(local.address).child.signals).toEqual(["SIGTERM"]);
    carrier.write(Buffer.from("x"));
    expect(t.at(tailnet.address).child.written).toEqual([Buffer.from("x")]);
    t.at(tailnet.address).child.end(255);
    expect(t.seen).toMatchObject({ closed: 1, failures: [] });
  });

  test("is still there for a setup command, through its own control socket", async () => {
    const t = setup();
    await t.attempt();
    await t.ahead();
    t.at(local.address).child.out(ok);
    const opened = t.open.setup(async (deps, live) => {
      const result = await deps.transport.open("setup", {
        kind: "person",
        person: false,
        shared: live,
      });
      return { live, ok: result.ok && !!result.start(), control: deps.control(entry.id) };
    });
    expect(await opened).toEqual({
      live: true,
      ok: true,
      control: { ok: true, path: `/run/ws/${entry.id}-1.ctl` },
    });
    expect(t.spawned.at(-1)!.args).toContain(`ControlPath=/run/ws/${entry.id}-1.ctl`);
  });

  test.each(["linux", "win32"] as const)(
    "setup uses the learned address where an old server answered on %s",
    async (os) => {
      const t = setup({
        platform: platformFor(os),
        entry: { ways: [tailnet], identityFile: undefined },
      });
      await t.attempt();
      await t.ends("host", noAnswer);
      t.at(tailnet.address).child.end(2);
      await settle();
      expect(t.seen.failures).toEqual([{ state: "not-installed", reason: "old" }]);

      await t.open.setup(async (deps, live) => {
        const result = await deps.transport.open("setup", {
          kind: "person",
          person: false,
          shared: live,
        });
        expect(result.ok && result.start()).toBeTruthy();
      });
      const args = t.spawned.at(-1)!.args;
      expect(args).toContain(`HostName=${tailnet.address}`);
      expect(args.join(" ")).toContain(`-p ${tailnet.port} `);
    },
  );

  test("ends the attempt too when no server runs there", async () => {
    const t = setup();
    await t.attempt();
    await t.ahead();
    t.at(local.address).child.out("WHALESHARK-ATTACH 1 not-running\n");
    expect(t.seen.failures).toEqual([{ state: "not-running" }]);
    expect(t.at("host").child.signals).toEqual(["SIGTERM"]);
  });

  test("closing the attempt ends every ssh, and starts none after", async () => {
    const t = setup();
    const carrier = await t.attempt();
    carrier.close();
    await t.ahead();
    expect(t.started()).toEqual(["host"]);
    expect(t.at("host").child.signals).toEqual(["SIGTERM"]);
  });
});

describe("an address that the server told", () => {
  test("gets the person's user and key, and only a host key that is known already", async () => {
    const t = setup();
    await t.attempt();
    await t.ahead();
    const { args, options } = t.at(tailnet.address);
    for (const setting of [
      "ProxyCommand=none",
      "ProxyJump=none",
      "BatchMode=yes",
      "StrictHostKeyChecking=yes",
      'UserKnownHostsFile="/own/known"',
      "GlobalKnownHostsFile=none",
    ])
      expect(args).toContain(setting);
    expect(args.join(" ")).toContain("-p 2222 -l sam -i /keys/box -- build.example.test");
    expect(options.env).not.toHaveProperty("SSH_ASKPASS");
    expect(t.trusted).toEqual([{ id: entry.id, hostKeys: [key], ownKey: undefined }]);
  });

  test("is not connected to while no host key of the computer is known", async () => {
    const t = setup({ known: [] });
    await t.attempt();
    await t.ends("host", noAnswer);
    expect(t.started()).toEqual(["host"]);
    expect(t.seen.failures).toEqual([{ state: "unavailable", message: "Connection timed out" }]);
  });

  test("raises no alarm when another computer answers or it takes no key of this device", async () => {
    const t = setup();
    await t.attempt();
    await t.ends("host", noAnswer);
    await t.ends(local.address, "REMOTE HOST IDENTIFICATION HAS CHANGED!\n");
    await t.ends(tailnet.address, denied);
    expect(t.seen.failures).toEqual([{ state: "unavailable", message: "Connection timed out" }]);
    expect(t.log.join("\n")).not.toContain("192.168");
  });

  test("that led to another server is left out until the host of the connection worked", async () => {
    const t = setup({ entry: { ways: [local] } });
    const carrier = await t.attempt();
    await t.ends("host", noAnswer);
    t.at(local.address).child.out(ok);
    carrier.refuse!();
    carrier.close();
    const next = await t.attempt();
    await t.ahead();
    expect(t.started()).toEqual(["host", local.address, "host"]);
    t.at("host").child.out(ok);
    next.close();
    await t.attempt();
    await t.ahead();
    expect(t.started().at(-1)).toBe(local.address);
  });
});

describe("a person who connects", () => {
  test("is asked nothing while another way may let this device in", async () => {
    const t = setup();
    await t.attempt("person");
    await t.ends("host", denied);
    expect(t.begun).not.toHaveBeenCalled();
    t.at(local.address).child.out(ok);
    expect(t.seen).toMatchObject({ connected: 1, failures: [] });
    expect(t.begun).not.toHaveBeenCalled();
  });

  test("is asked at the host of the connection once no way did", async () => {
    const t = setup();
    await t.attempt("person");
    await t.ends("host", denied);
    await t.ends(local.address, denied);
    await t.ends(tailnet.address, noAnswer);
    expect(t.begun).toHaveBeenCalledOnce();
    expect(t.started().at(-1)).toBe("host");
    expect(t.at("host").args).toContain("BatchMode=no");
    t.at("host").child.out(ok);
    expect(t.seen).toMatchObject({ connected: 1, failures: [] });
  });

  test("still gets the warning about a changed host key of that host", async () => {
    const t = setup();
    await t.attempt("person");
    await t.ends("host", "REMOTE HOST IDENTIFICATION HAS CHANGED!\n");
    await t.ends(local.address, noAnswer);
    await t.ends(tailnet.address, noAnswer);
    expect(t.seen.failures).toMatchObject([{ state: "needs-person", reason: "host-key-changed" }]);
    expect(t.begun).not.toHaveBeenCalled();
  });
});
