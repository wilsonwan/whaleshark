import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { ListedComputer } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { linux } from "../platform";
import { findWay, joinedEntry, type JoinDeps, type Keys } from "./join";
import { OwnSshFiles } from "./own-files";
import { fakeSpawn, temporaryFolder } from "./test-support";

const kiln: ListedComputer = {
  id: "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10",
  name: "Kiln",
  user: "ada",
  addresses: [
    { address: "192.0.2.7", port: 22 },
    { address: "2001:db8::7", port: 2222 },
  ],
  hostKeys: [{ type: "ssh-ed25519", encoded: "AAAA" }],
};
const denied = "ada@kiln: Permission denied (publickey).";
const otherKey = "Host key verification failed.";
const both: Keys = ["person", "own"];

let folder: string;
let remove: () => Promise<void>;
beforeEach(async () => {
  ({ path: folder, remove } = await temporaryFolder());
});
afterEach(() => remove());

/** Runs with an `ssh` that ends as each answer says, in turn. */
async function run(answers: [number, string?][], keys = both, change: Partial<JoinDeps> = {}) {
  const { spawn, spawned } = fakeSpawn();
  const left = [...answers];
  const files = new OwnSshFiles(folder);
  files.publicKey();
  const way = await findWay(kiln, keys, {
    platform: linux,
    files,
    openssh: async () => ({ ok: true, program: "ssh" }),
    env: {},
    home: "/home/ada",
    connect: async () => "open",
    spawn: ((...given: Parameters<typeof spawn>) => {
      const child = spawn(...given);
      const [code, text = ""] = left.shift()!;
      queueMicrotask(() => {
        spawned.at(-1)!.child.err(text);
        spawned.at(-1)!.child.end(code);
      });
      return child;
    }) as typeof spawn,
    ...change,
  });
  expect(readdirSync(join(folder, "ssh")).filter((name) => name.startsWith("known"))).toEqual([]);
  return { way, runs: spawned.map(({ args }) => args) };
}

test("takes the first key that gets in, the person's before the app's own", async () => {
  const person = await run([[0]]);
  expect(person.way).toEqual({ state: "access", host: "192.0.2.7", port: 22, own: false });
  expect(person.runs[0]).toContain("BatchMode=yes");
  const own = await run([[255, denied], [0]]);
  expect(own.way).toMatchObject({ state: "access", own: true });
  expect(own.runs[1]!.slice(0, 2)).toEqual(["-F", "none"]);
});

test("a computer that takes no key ends the search, also one that took the app's key away", async () => {
  const none = { state: "no-access", host: "192.0.2.7", port: 22 };
  expect(
    (
      await run([
        [255, denied],
        [255, denied],
      ])
    ).way,
  ).toEqual(none);
  expect((await run([[77]], ["own"])).way).toEqual(none);
});

test("another computer at one address does not hide the right one at the next", async () => {
  const { way, runs } = await run([[255, otherKey], [0]]);
  expect(way).toEqual({ state: "access", host: "[2001:db8::7]", port: 2222, own: false });
  expect(runs).toHaveLength(2);
  expect(
    (
      await run([
        [255, otherKey],
        [255, otherKey],
      ])
    ).way,
  ).toEqual({ state: "other-key" });
});

test("runs nothing where no address answers, no host key is known, or OpenSSH is missing", async () => {
  expect(await run([], both, { connect: async () => "refused" })).toEqual({
    way: { state: "unreachable" },
    runs: [],
  });
  const message = "Install OpenSSH.";
  expect(await run([], both, { openssh: async () => ({ ok: false, message }) })).toEqual({
    way: { state: "unreachable", message },
    runs: [],
  });
});

test("the hub leads there only where no address answers, with the same host keys", async () => {
  const askpass = { program: "/run/ws/askpass", socket: "/run/ws/askpass.sock", token: "t" };
  const end = vi.fn();
  const hubWays: JoinDeps["hubWays"] = {
    leadsTo: (computer): computer is string => computer === kiln.id,
    open: () => ({ askpass, end }),
  };
  const connect = async () => "timeout" as const;
  const { way, runs } = await run([[255, denied], [0]], both, { hubWays, connect });
  expect(way).toEqual({ state: "access", host: "192.0.2.7", port: 22, own: true });
  for (const args of runs) {
    expect(args).toContain("ProxyCommand='/run/ws/askpass' lead stream");
    expect(args.some((arg) => arg.startsWith("HostKeyAlias="))).toBe(true);
  }
  expect(end).toHaveBeenCalledTimes(2);
  const direct = await run([[0]], both, { hubWays });
  expect(direct.runs.flat().join(" ")).not.toContain("ProxyCommand");
});

test("the connection keeps the host keys and says whose key it uses", () => {
  const where = { host: "192.0.2.7", port: 22 };
  expect(joinedEntry("0123456789ab", kiln, { ...where, own: true })).toEqual({
    ...where,
    id: "0123456789ab",
    name: "Kiln",
    user: "ada",
    connectAtStart: true,
    serverId: kiln.id,
    hostKeys: kiln.hostKeys,
    ownKey: true,
  });
  expect(joinedEntry("0123456789ab", kiln, { ...where, own: false })).not.toHaveProperty("ownKey");
});
