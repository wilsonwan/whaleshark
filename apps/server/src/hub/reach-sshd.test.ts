import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodeStreamControl, preamble, type HubState } from "@whaleshark/protocol";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { holder, registerPhoneHooks, sshd, withoutSshd } from "../phones/test-phones-sshd.ts";
import { sshPortVariable, TestSshd, type KeyHolder } from "../phones/test-sshd.ts";
import { connect, dataDir, root, socketPath, start, stop } from "../test-session-server.ts";
import { connectProtocolClient, startTestServer, type ProtocolClient } from "../test-support.ts";
import { hubReachWord, reachSocketName } from "./program.ts";
import { strangerId, throughHub } from "./test-reach.ts";

const opened = "WHALESHARK-HUB 1 open\n";
const slow = { timeout: 20_000 };
const ends: (() => unknown)[] = [];

const startHub = () => start("phones", { [sshPortVariable]: String(sshd.port) });

async function serverId({ client }: ProtocolClient): Promise<string> {
  const { entities } = await client.call("directory.subscribe", {});
  for (const entity of entities) if (entity.kind === "machine") return entity.data.serverId!;
  throw new Error("The directory has no machine");
}

async function chooseHub({ client }: ProtocolClient, hub: string): Promise<void> {
  const stamp = { at: Date.now(), count: 1, by: "test" };
  await client.call("savedSettings.put", {
    settings: [{ name: "hub.computer", value: hub, stamp }],
  });
}

const state = ({ client }: ProtocolClient): Promise<HubState> => client.call("hub.subscribe", {});

/** A computer with its own server and its own SSH server, which joined the hub. */
async function joined(hubApp: ProtocolClient, name: string) {
  const home = join(root, `${name}-home`);
  const data = join(root, `${name}-data`);
  mkdirSync(join(home, ".ssh"), { recursive: true, mode: 0o700 });
  const own = await TestSshd.start(root, home);
  ends.push(() => own.stop());
  const device = holder(undefined, own);
  const keys = join(home, ".ssh/authorized_keys");
  writeFileSync(keys, `restrict,pty ssh-ed25519 ${device.sshKey}\n`, { mode: 0o600 });
  const server = startTestServer("phones", ["run", "--data-dir", data], {
    env: { HOME: home, [sshPortVariable]: String(own.port) },
  });
  await server.waitForLog(/^Listening on /m);
  const app = await connectProtocolClient(join(data, "server.sock"));
  ends.push(() => app.close());
  const [hub, computer] = [await serverId(hubApp), await serverId(app)];
  await chooseHub(app, hub);
  const { key } = await app.client.call("hub.key", { hub });
  const admitted = await hubApp.client.call("hub.admit", { computer, name, key });
  if (admitted.state !== "admitted") throw new Error(JSON.stringify(admitted));
  const [type, encoded] = sshd.hostKey.split(" ") as [string, string];
  const { user, addresses } = admitted;
  await app.client.call("hub.join", { hub, user, addresses, hostKeys: [{ type, encoded }] });
  await app.client.call("hub.reach", { hub, on: true });
  return { app, computer, own, device, home, server };
}

async function reachable(app: ProtocolClient, ...computers: string[]): Promise<void> {
  await expect
    .poll(async () => (await state(app)).reach?.computers.toSorted(), slow)
    .toEqual(computers.toSorted());
}

const through = async (computer: string) => {
  const way = await throughHub(join(root, `w${ends.length}.sock`), socketPath, computer);
  ends.push(way.close);
  return way;
};

function talk(device: KeyHolder, args: string[], command: string) {
  const child = device.spawn(args, command);
  const said = { text: "", errors: "", ended: false };
  child.stdout!.on("data", (chunk: Buffer) => (said.text += chunk.toString()));
  child.stderr!.on("data", (chunk: Buffer) => (said.errors += chunk.toString()));
  child.once("close", () => (said.ended = true));
  return { said, write: (text: string) => void child.stdin!.write(text) };
}

const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
});

describe.skipIf(withoutSshd)("Computers reached through the hub", { timeout: 90_000 }, () => {
  registerPhoneHooks();

  test("a device signs in to each computer through the hub, until that is taken away", async () => {
    let hub = await startHub();
    let app = await connect();
    await chooseHub(app, await serverId(app));
    await app.client.call("hub.reach", { hub: await serverId(app), on: true });
    const [lamp, desk] = await Promise.all([joined(app, "lamp"), joined(app, "desk")]);
    await reachable(app, lamp.computer, desk.computer);
    expect(statSync(join(dataDir, reachSocketName)).mode & 0o777).toBe(0o600);

    const toLamp = await through(lamp.computer);
    const toDesk = await through(desk.computer);
    const [one, two] = await Promise.all([
      lamp.device.run('echo "$HOME"', { args: toLamp.args }),
      desk.device.run('echo "$HOME"', { args: toDesk.args }),
    ]);
    expect([one.stdout, two.stdout]).toEqual([`${lamp.home}\n`, `${desk.home}\n`]);

    const large = randomBytes(20_000_000);
    writeFileSync(join(lamp.home, "large"), large);
    const [down, up] = await Promise.all([
      lamp.device.run('cat "$HOME/large"', { args: toLamp.args }),
      lamp.device.run('cat > "$HOME/copy"; echo done', { args: toLamp.args, input: large }),
    ]);
    expect(hash(Buffer.from(down.stdout, "latin1"))).toBe(hash(large));
    expect(up.stdout).toBe("done\n");
    expect(hash(readFileSync(join(lamp.home, "copy")))).toBe(hash(large));

    const crossed = await lamp.device.run("id", { args: toDesk.args });
    expect(crossed.stderr).toMatch(/Host key verification failed/);
    const stranger = holder(undefined, lamp.own);
    expect((await stranger.run("id", { args: toLamp.args })).stderr).toMatch(/Permission denied/);

    const open = talk(lamp.device, toLamp.args, "cat");
    const other = talk(desk.device, toDesk.args, "cat");
    open.write("one\n");
    other.write("two\n");
    await expect.poll(() => [open.said.text, other.said.text], slow).toEqual(["one\n", "two\n"]);
    await app.client.call("hub.remove", { computer: lamp.computer, name: "lamp" });
    await expect.poll(() => open.said.ended, slow).toBe(true);
    expect((await lamp.device.run("id", { args: toLamp.args })).code).toBe(255);
    expect(toLamp.codes.at(-1)).toBe("not_found");
    other.write("three\n");
    await expect.poll(() => other.said.text, slow).toBe("two\nthree\n");

    await stop(hub);
    await expect.poll(() => other.said.ended, slow).toBe(true);
    hub = await startHub();
    app = await connect();
    await reachable(app, desk.computer);
    const again = await through(desk.computer);
    expect((await desk.device.run("echo back", { args: again.args })).stdout).toBe("back\n");
    expect(hub.stderr()).not.toMatch(/ssh-ed25519|PRIVATE/);
  });

  test("the key of a computer keeps its own line and opens nothing at another", async () => {
    await startHub();
    const app = await connect();
    await chooseHub(app, await serverId(app));
    await app.client.call("hub.reach", { hub: await serverId(app), on: true });
    const lamp = await joined(app, "lamp");
    await reachable(app, lamp.computer);
    const thief = holder();
    const key = Buffer.from(thief.publicKey).toString("base64");
    await app.client.call("hub.admit", { computer: strangerId, name: "Thief", key });

    const line = Buffer.from('{"reach":1}\n');
    const answers = new Set<string>();
    for (const computer of [lamp.computer, strangerId, "9".repeat(8) + strangerId.slice(8)]) {
      const wide = encodeStreamControl({ type: "open-computer", stream: 1, computer });
      const early = await thief.run(hubReachWord, { input: Buffer.from(wide) });
      expect(early.stdout).toBe(opened);
      const late = await thief.run(hubReachWord, { input: Buffer.concat([line, preamble, wide]) });
      answers.add(late.stdout);
    }
    const ssh = encodeStreamControl({ type: "open-ssh", stream: 1 });
    const late = await thief.run(hubReachWord, { input: Buffer.concat([line, preamble, ssh]) });
    answers.add(late.stdout);
    expect(answers.size).toBe(1);
    expect([...answers][0]).not.toContain(lamp.computer);

    for (const word of [` ${hubReachWord}`, `${hubReachWord} ${lamp.computer}`, "reach.sock"])
      expect((await thief.run(word, { input: line })).stdout, word).toBe(
        "WHALESHARK-HUB 1 invalid\n",
      );
    const forward = ["-W", `127.0.0.1:${lamp.own.port}`];
    const forwarded = await thief.run(undefined, { args: forward });
    expect([forwarded.code, forwarded.stdout]).toEqual([255, ""]);
    expect((await state(app)).reach?.computers).toEqual([lamp.computer]);
    const way = await through(lamp.computer);
    expect((await lamp.device.run("echo here", { args: way.args })).stdout).toBe("here\n");
  });
});
