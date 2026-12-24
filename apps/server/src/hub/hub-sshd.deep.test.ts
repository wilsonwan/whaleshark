import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import { keys, mine, registerPhoneHooks, withoutSshd } from "../phones/test-phones-sshd.ts";
import { connect, root, stop } from "../test-session-server.ts";
import type { ProtocolClient } from "../test-support.ts";
import { isChange, link, received, registerOtherHooks, startOther } from "./test-hub-other.ts";
import { chooseHub, joinHub, newStamp, serverId, startHub } from "./test-hub-sshd.ts";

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

describe.skipIf(withoutSshd)("the hub over a real SSH server", { timeout: 90_000 }, () => {
  registerPhoneHooks();
  registerOtherHooks();

  test("a request on one computer reaches a phone at the hub, its end follows, and turning off cleans both", async () => {
    let hubServer = await startHub();
    let app = await connect();
    const hub = await serverId(app);
    const other = await startOther();
    const stamp = newStamp();
    for (const one of [app, other.app]) await chooseHub(one, hub, stamp);
    await joinHub(app, other.app);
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
    for (const one of [app, other.app]) await chooseHub(one, null);
    expect(keys()).toBe(mine);
    expect(existsSync(join(other.data, "hub"))).toBe(false);
  });
});
