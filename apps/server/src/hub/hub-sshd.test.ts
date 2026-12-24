import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import {
  holder,
  letIn,
  registerPhoneHooks,
  sshd,
  withoutSshd,
} from "../phones/test-phones-sshd.ts";
import { connect, dataDir, home, root } from "../test-session-server.ts";
import { maxHubTakeBytes } from "./program.ts";
import { link, received, registerOtherHooks, startOther } from "./test-hub-other.ts";
import { admit, chooseHub, serverId, startHub } from "./test-hub-sshd.ts";

const taken = "WHALESHARK-HUB 1 taken\n";
const gone = "WHALESHARK-HUB 1 gone\n";
const invalid = "WHALESHARK-HUB 1 invalid\n";
const computerId = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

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
  registerOtherHooks();

  test("a hub that shows another host key gets nothing", async () => {
    await startHub();
    const app = await connect();
    const hub = await serverId(app);
    const other = await startOther();
    for (const one of [app, other.app]) await chooseHub(one, hub);
    const { key } = await other.app.client.call("hub.key", { hub });
    const { user, addresses } = await admit(app, await serverId(other.app), key);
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
    await chooseHub(app, await serverId(app));
    await app.client.call("hub.follow", {});
    const lamp = holder();
    await admit(app, computerId, Buffer.from(lamp.publicKey).toString("base64"));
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
    await chooseHub(app, await serverId(app));
    await app.client.call("hub.follow", {});
    const [lamp, stays] = [holder(), holder()];
    const encoded = (one: typeof lamp) => Buffer.from(one.publicKey).toString("base64");
    await admit(app, computerId, encoded(lamp));
    await admit(app, "1a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d", encoded(stays));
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
    await chooseHub(app, await serverId(app));
    const [phone, lamp] = [holder(), holder()];
    await letIn(app, phone);
    await admit(app, computerId, Buffer.from(lamp.publicKey).toString("base64"));
    expect(await app.client.call("phones.subscribe", {})).toMatchObject({
      phones: [{ name: "Pixel" }],
    });
    expect((await phone.run("echo in")).stdout).toBe("in\n");
    await chooseHub(app, null);
    expect((await lamp.run("x")).stderr).toMatch(/Permission denied/);
    expect((await phone.run("echo in")).stdout).toBe("in\n");
    expect(existsSync(join(dataDir, "hub"))).toBe(false);
  });
});
