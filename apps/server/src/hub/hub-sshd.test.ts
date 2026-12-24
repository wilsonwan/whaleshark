import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import type { HubState, KeptHubNotice } from "@whaleshark/protocol";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { connect, dataDir, home, root, start, stop } from "../test-session-server.ts";
import {
  connectProtocolClient,
  startTestServer,
  type ProtocolClient,
  type ServerProcess,
} from "../test-support.ts";
import { sshPortVariable } from "../phones/test-sshd.ts";
import {
  holder,
  keys,
  letIn,
  mine,
  registerPhoneHooks,
  sshd,
  withoutSshd,
} from "../phones/test-phones-sshd.ts";
import { maxHubTakeBytes } from "./program.ts";

const taken = "WHALESHARK-HUB 1 taken\n";
const gone = "WHALESHARK-HUB 1 gone\n";
const invalid = "WHALESHARK-HUB 1 invalid\n";
const computerId = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const others: ProtocolClient[] = [];
afterEach(() => {
  for (const one of others.splice(0)) one.close();
});

const startHub = () => start("phones", { [sshPortVariable]: String(sshd.port) });

/** A second computer, with a data folder and a home folder of its own. */
async function startOther(): Promise<{
  server: ServerProcess;
  data: string;
  app: ProtocolClient;
}> {
  const data = join(root, "other-data");
  const otherHome = join(root, "other-home");
  mkdirSync(otherHome, { recursive: true, mode: 0o700 });
  const server = startTestServer("sessions", ["run", "--data-dir", data], {
    env: { HOME: otherHome, WHALESHARK_FAKE_PACED: "0", WHALESHARK_TERMINAL_HOST: "detached" },
  });
  await server.waitForLog(/^Listening on /m);
  const app = await connectProtocolClient(join(data, "server.sock"));
  others.push(app);
  return { server, data, app };
}

async function serverId(app: ProtocolClient): Promise<string> {
  const { entities } = await app.client.call("directory.subscribe", {});
  for (const entity of entities) if (entity.kind === "machine") return entity.data.serverId!;
  throw new Error("The directory has no machine");
}

let count = 0;
const newStamp = () => ({ at: Date.now(), count: ++count, by: "test" });
async function choose(app: ProtocolClient, hub: string | null, stamp = newStamp()): Promise<void> {
  const { refused } = await app.client.call("savedSettings.put", {
    settings: [{ name: "hub.computer", value: hub, stamp }],
  });
  expect(refused).toEqual([]);
}

async function admit(app: ProtocolClient, key: string, computer = computerId) {
  const admitted = await app.client.call("hub.admit", { computer, name: "Lamp", key });
  if (admitted.state !== "admitted") throw new Error(JSON.stringify(admitted));
  return admitted;
}

/** Joins the second computer to the hub as an app does that is connected to both. */
async function join2(app: ProtocolClient, other: ProtocolClient, hub: string): Promise<void> {
  const { key } = await other.client.call("hub.key", { hub });
  const { user, addresses } = await admit(app, key, await serverId(other));
  const [type, encoded] = sshd.hostKey.split(" ") as [string, string];
  await other.client.call("hub.join", { hub, user, addresses, hostKeys: [{ type, encoded }] });
}

const link = async (app: ProtocolClient): Promise<HubState["link"]> =>
  (await app.client.call("hub.subscribe", {})).link;

const isChange = ({ notice }: KeptHubNotice) => "change" in notice;
/** What sessions told, without the notices that the hub was chosen. */
const received = (phone: ProtocolClient): KeptHubNotice[] =>
  phone.events
    .flatMap((event) => (event.name === "hub.notices" ? event.data.notices : []))
    .filter((one) => !isChange(one));

async function askPerson(app: ProtocolClient): Promise<string> {
  const path = join(root, "project");
  const { project } = await app.client.call("projects.add", { path });
  await app.client.call("projects.setTrust", { project: project.id, trust: "trusted" });
  const { session } = await app.client.call("sessions.start", {
    project: project.id,
    agent: "fake",
    mode: "ask",
  });
  await app.client.call("sessions.send", { session: session.id, text: "approval" });
  return session.id;
}

const notice = (id: string, more = {}) => ({
  id,
  session: `session-${id}`,
  cause: "failed",
  request: null,
  at: 1,
  ...more,
});
const input = (...notices: unknown[]) => `${JSON.stringify({ notices })}\n`;

describe.skipIf(withoutSshd)("the hub over a real SSH server", { timeout: 90_000 }, () => {
  registerPhoneHooks();

  test("a request on one computer reaches a phone at the hub, its end follows, and turning off cleans both", async () => {
    let hubServer = await startHub();
    let app = await connect();
    const hub = await serverId(app);
    const other = await startOther();
    const stamp = newStamp();
    for (const one of [app, other.app]) await choose(one, hub, stamp);
    await join2(app, other.app, hub);
    await expect
      .poll(async () => (await link(other.app))?.state, { timeout: 15_000 })
      .toBe("reached");
    const keyPath = join(other.data, "hub/key");
    expect(statSync(keyPath).mode & 0o777).toBe(0o600);
    const log = () => hubServer.stderr() + other.server.stderr();
    const kept = async () => (await app.client.call("hub.follow", {})).notices;
    await expect
      .poll(async () => (await kept()).map(({ computer }) => computer).sort(), { timeout: 15_000 })
      .toEqual([hub, await serverId(other.app)].sort());
    const chosen = await kept();
    expect(chosen.every(isChange)).toBe(true);
    expect(new Set(chosen.map(({ notice: { id } }) => id)).size).toBe(1);

    const session = await askPerson(other.app);
    await expect.poll(() => received(app).length, { timeout: 15_000 }).toBe(1);
    const [first] = received(app);
    expect(first).toMatchObject({
      computer: await serverId(other.app),
      notice: { session, cause: "needs-you", request: { kind: "approval" }, project: "project" },
    });

    await stop(hubServer);
    await other.app.client.call("sessions.stop", { session });
    await expect
      .poll(async () => (await link(other.app))?.message, { timeout: 20_000 })
      .toMatch(/not running on the hub/);
    hubServer = await startHub();
    app = await connect();
    const phone = app;
    await phone.client.call("hub.follow", {});
    await expect
      .poll(() => received(phone).map((one) => one.notice), { timeout: 30_000 })
      .toEqual([{ id: first!.notice.id, session, ended: true }]);

    const secret = readFileSync(keyPath, "utf8").split("\n")[1]!;
    expect(log()).not.toContain(secret);
    expect(keys()).toContain("whaleshark-hub-");
    for (const one of [app, other.app]) await choose(one, null);
    expect(keys()).toBe(mine);
    expect(existsSync(join(other.data, "hub"))).toBe(false);
  });

  test("a hub that shows another host key gets nothing", async () => {
    await startHub();
    const app = await connect();
    const hub = await serverId(app);
    const other = await startOther();
    for (const one of [app, other.app]) await choose(one, hub);
    const { key } = await other.app.client.call("hub.key", { hub });
    const { user, addresses } = await admit(app, key, await serverId(other.app));
    const encoded = holder().sshKey;
    await other.app.client.call("hub.join", {
      hub,
      user,
      addresses,
      hostKeys: [{ type: "ssh-ed25519", encoded }],
    });
    await expect
      .poll(async () => (await link(other.app))?.state, { timeout: 15_000 })
      .toBe("failed");
    expect((await link(other.app))?.message).toMatch(/another host key/);
    expect((await app.client.call("hub.subscribe", {})).members).toMatchObject([{ lastAt: null }]);
  });

  test("the key of a computer can hand over notices and do nothing else", async () => {
    await startHub();
    const app = await connect();
    await choose(app, await serverId(app));
    await app.client.call("hub.follow", {});
    const lamp = holder();
    await admit(app, Buffer.from(lamp.publicKey).toString("base64"));
    const made = join(home, "made");
    const port = String(sshd.port);
    const remote = `${userInfo().username}@127.0.0.1`;

    const tries: [string | undefined, Parameters<typeof lamp.run>[1]?][] = [
      [`touch ${made}; echo ran`],
      ["sh -s", { input: `touch ${made}; echo ran\n` }],
      [undefined, { input: `touch ${made}\necho ran\n` }],
      ["attach", { input: '{"type":"hello"}\n' }],
      [`cat ${join(home, ".ssh/authorized_keys")}`],
      ["x", { input: `{${"x".repeat(maxHubTakeBytes + 10)}\n` }],
      ["x", { input: `${JSON.stringify({ notices: [], member: "f".repeat(32) })}\n` }],
      ["x", { input: input(...Array.from({ length: 51 }, (_, at) => notice(`n${at}`))) }],
      ["env", { args: ["-A", "-X"] }],
    ];
    for (const [command, options] of tries)
      expect((await lamp.run(command, options)).stdout).toBe(invalid);
    const terminal = await lamp.run(undefined, { args: ["-tt"], input: `touch ${made}\n` });
    expect(terminal.stderr).toMatch(/PTY allocation request failed/);
    const files = await lamp.run(undefined, {
      program: "sftp",
      args: ["-P", port, remote],
      input: `put /etc/hostname ${made}\n`,
    });
    expect(files.code).not.toBe(0);
    expect(existsSync(made)).toBe(false);
    expect(
      (await lamp.run("x", { args: ["-R", "0:127.0.0.1:1", "-o", "ExitOnForwardFailure=yes"] }))
        .stderr,
    ).toMatch(/remote port forwarding failed/);
    expect((await lamp.run(undefined, { args: ["-W", `127.0.0.1:${port}`] })).stderr).toMatch(
      /administratively prohibited|open failed/,
    );

    const claimed = notice("n1", { computer: await serverId(app), title: "$(touch made); `id`" });
    expect((await lamp.run("hub-take", { input: input(claimed) })).stdout).toBe(taken);
    await expect.poll(() => received(app).length).toBe(1);
    expect(received(app)).toMatchObject([
      { computer: computerId, notice: { id: "n1", title: "$(touch made); `id`" } },
    ]);
  });

  test("a removed computer is out at once, also over a connection that is open", async () => {
    await startHub();
    const app = await connect();
    await choose(app, await serverId(app));
    await app.client.call("hub.follow", {});
    const [lamp, stays] = [holder(), holder()];
    const encoded = (one: typeof lamp) => Buffer.from(one.publicKey).toString("base64");
    await admit(app, encoded(lamp));
    await admit(app, encoded(stays), "1a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d");
    const args = await lamp.open(join(root, "lamp.sock"));
    expect((await lamp.run("x", { args, input: input(notice("n1")) })).stdout).toBe(taken);

    const waiting = lamp.spawn(args, "x");
    let printed = "";
    waiting.stdout?.on("data", (chunk: Buffer) => (printed += chunk.toString()));
    await app.client.call("hub.remove", { computer: computerId, name: "Lamp" });
    waiting.stdin?.end(input(notice("n2")));
    await expect.poll(() => printed, { timeout: 15_000 }).toBe(gone);
    expect((await lamp.run("x", { args, input: input(notice("n3")) })).stdout).toBe(gone);
    expect((await lamp.run("x")).stderr).toMatch(/Permission denied/);
    expect((await stays.run("x", { input: input(notice("n4")) })).stdout).toBe(taken);
    await expect.poll(() => received(app).map((one) => one.notice.id)).toEqual(["n1", "n4"]);
  });

  test("the lines of phones and of computers leave each other alone", async () => {
    await startHub();
    const app = await connect();
    await choose(app, await serverId(app));
    const [phone, lamp] = [holder(), holder()];
    await letIn(app, phone);
    await admit(app, Buffer.from(lamp.publicKey).toString("base64"));
    expect(await app.client.call("phones.subscribe", {})).toMatchObject({
      phones: [{ name: "Pixel" }],
    });
    expect((await phone.run("echo in")).stdout).toBe("in\n");
    await choose(app, null);
    expect((await lamp.run("x")).stderr).toMatch(/Permission denied/);
    expect((await phone.run("echo in")).stdout).toBe("in\n");
    expect(existsSync(join(dataDir, "hub"))).toBe(false);
  });
});
