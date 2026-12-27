import { randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { maxPhones } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { databaseFileName } from "../database.ts";
import { entryPath } from "../paths.ts";
import {
  holder,
  keysPath,
  letIn,
  list,
  registerPhoneHooks,
  withoutSshd,
} from "../phones/test-phones-sshd.ts";
import { phoneKey } from "../phones/test-phones.ts";
import { installProgram } from "../phones/test-sshd.ts";
import { connect, home, dataDir, stop } from "../test-session-server.ts";
import { withTimeout, type ProtocolClient } from "../test-support.ts";
import { admit, chooseHub, serverId, startHub, newStamp } from "./test-hub-sshd.ts";
import { joined, registerReachHooks, slow } from "./test-reach-sshd.ts";

const status = (app: ProtocolClient) => app.client.call("hub.devices", {});
const device = (key: string) => ({
  key,
  name: "Pixel",
  device: "phone" as const,
  by: "abcdef123456",
});

async function setup() {
  const server = await startHub();
  installProgram(home, entryPath, dataDir);
  const app = await connect();
  const hub = await serverId(app);
  await chooseHub(app, hub);
  const owner = holder();
  const key = owner.publicKey.toString("base64");
  await app.client.call("phones.letIn", { key, name: "Desktop" });
  const caller = await owner.attach();
  const seed = randomBytes(32);
  const phone = holder(seed);
  const approval = device(phone.publicKey.toString("base64"));
  return { app, server, hub, caller, approval, phone, seed };
}

describe.skipIf(withoutSshd)("devices of the hub over SSH", { timeout: 90000 }, () => {
  registerPhoneHooks();
  registerReachHooks();

  test("removal also ends the connection made before pairing again", async () => {
    const { app, caller, phone, approval } = await setup();
    await caller.client.call("hub.approveDevice", approval);
    const first = await phone.attach();
    await letIn(app, phone);
    await first.client.call("ping", {});
    await app.client.call("hub.removeDevice", { key: approval.key });
    await withTimeout(first.ended, 5000, "the original connection to end");
  });

  test("a returning computer drops obsolete hub lines but keeps independent lines", async () => {
    const { app, hub, caller, approval } = await setup();
    const moon = await joined(app, "moon");
    const local = device(phoneKey(8));
    await moon.app.client.call("phones.letIn", local);
    await caller.client.call("hub.approveDevice", local);
    await caller.client.call("hub.approveDevice", approval);
    await moon.app.client.call("hub.switchDevices", { hub, on: true });
    await expect.poll(() => list(moon.app), slow).toHaveLength(2);
    const { key } = await moon.app.client.call("hub.key", { hub });
    await stop(moon.server);
    await chooseHub(app, null);
    await chooseHub(app, hub);
    await admit(app, moon.computer, key);
    const back = await moon.launch();
    await expect.poll(async () => (await status(app)).computers[0]?.applied, slow).toBe(3);
    expect(await list(back.app)).toMatchObject([{ key: local.key }]);
  });

  test("leaving withdraws the computer from the old hub", async () => {
    const { app, hub, caller, approval, phone } = await setup();
    const moon = await joined(app, "moon");
    await caller.client.call("hub.approveDevice", approval);
    const active = await phone.attach();
    const computers = async () => (await active.client.call("hub.deviceComputers", {})).computers;
    await moon.app.client.call("hub.switchDevices", { hub, on: true });
    await expect.poll(computers, slow).toHaveLength(1);
    await chooseHub(moon.app, null);
    await expect.poll(async () => (await status(app)).computers[0]?.on, slow).toBe(false);
    expect(await computers()).toEqual([]);
  });

  test("cleanup retries after the keys folder becomes writable", async () => {
    const { app, hub, caller, approval } = await setup();
    const moon = await joined(app, "moon");
    await caller.client.call("hub.approveDevice", approval);
    await moon.app.client.call("hub.switchDevices", { hub, on: true });
    await expect.poll(() => list(moon.app), slow).toHaveLength(1);
    const folder = join(moon.home, ".ssh");
    chmodSync(folder, 0o500);
    try {
      await app.client.call("hub.remove", { computer: moon.computer, name: "moon" });
      await expect.poll(async () => (await status(moon.app)).problem, slow).toMatch(/read-only/);
    } finally {
      chmodSync(folder, 0o700);
    }
    await expect.poll(async () => (await status(moon.app)).problem, slow).toBeUndefined();
    expect(await list(moon.app)).toEqual([]);
  });

  test("only a managed connection can approve, and only a listed device gets descriptions", async () => {
    const { app, caller, approval } = await setup();
    expect((await status(app)).list?.devices).toEqual([]);
    const manual = holder();
    appendFileSync(keysPath, `\nssh-ed25519 ${manual.sshKey} hand\n`);
    const hand = await manual.attach();
    await hand.client.call("phones.introduce", approval);
    await expect(hand.client.call("hub.approveDevice", approval)).rejects.toThrow(/Whaleshark/);
    expect((await status(app)).list?.devices).toEqual([]);
    await expect(app.client.call("hub.approveDevice", approval)).rejects.toThrow(/Whaleshark/);
    await expect(caller.client.call("hub.deviceComputers", {})).rejects.toThrow(/Approve/);
    for (let n = 0; n < maxPhones; n++) {
      const key = n === 0 ? (await list(app))[0]!.key! : phoneKey(n);
      await caller.client.call("hub.approveDevice", { ...approval, key, device: "computer" });
    }
    await expect(caller.client.call("hub.approveDevice", approval)).rejects.toThrow(/Remove/);
    expect((await status(app)).list?.devices).toHaveLength(maxPhones);
  });

  test("approve once, get in twice, remove from both even after a restart and an older list", async () => {
    const { app, server, hub, caller, approval, phone, seed } = await setup();
    const { key } = approval;
    const moon = await joined(app, "moon");
    const sun = await joined(app, "sun");
    await expect(
      moon.app.client.call("hub.switchDevices", { hub: sun.computer, on: true }),
    ).rejects.toThrow(/Join/);
    const before = await moon.app.client.call("phones.letIn", approval);
    expect(before.state).toBe("let-in");
    for (const one of [moon, sun]) {
      expect((await status(one.app)).enabledFor).toBeNull();
      await one.app.client.call("hub.switchDevices", { hub, on: true });
    }
    await caller.client.call("hub.approveDevice", approval);
    const old = (await status(app)).list!;
    expect(old.devices).toMatchObject([approval]);
    const attached = await phone.attach();
    await expect
      .poll(
        async () =>
          (await attached.client.call("hub.deviceComputers", {})).computers.filter(
            (c) => c.hostKeys.length,
          ).length,
        slow,
      )
      .toBe(2);
    for (const one of [moon, sun]) {
      const client = holder(seed, one.own);
      await expect.poll(async () => (await client.run("echo yes")).stdout, slow).toBe("yes\n");
    }
    expect((await status(moon.app)).affected).toEqual([]);
    expect(await list(moon.app)).toMatchObject([{ id: "id" in before ? before.id : "" }]);
    const path = join(moon.home, ".ssh/authorized_keys");
    const hand = `ssh-ed25519 ${phone.sshKey} hand\n`;
    appendFileSync(path, hand);
    appendFileSync(keysPath, `\n${hand}`);
    installProgram(sun.home, entryPath, sun.data);
    const open = await holder(seed, sun.own).attach();
    await stop(moon.server);
    const result = await app.client.call("hub.removeDevice", { key });
    expect(result.keyElsewhere).toBe(true);
    await Promise.all([attached.ended, open.ended]);
    const receipt = async (computer: string) =>
      (await status(app)).computers.find((c) => c.computer === computer);
    await expect.poll(() => receipt(sun.computer), slow).toMatchObject({ applied: result.seq });
    expect((await receipt(moon.computer))!.applied).toBeLessThan(result.seq);
    const back = await moon.launch();
    await expect
      .poll(() => receipt(moon.computer), slow)
      .toMatchObject({ applied: result.seq, elsewhere: [key] });
    expect(await list(back.app)).toEqual([]);
    expect(readFileSync(path, "utf8")).toContain(hand);
    for (const one of [app, sun.app, back.app])
      expect((await one.client.call("phones.letIn", approval)).state).toBe("failed");
    await stop(server);
    const db = new DatabaseSync(join(dataDir, databaseFileName), { timeout: 5000 });
    db.prepare("UPDATE hub_device_lists SET snapshot=? WHERE hub=?").run(JSON.stringify(old), hub);
    db.close();
    await stop(back.server);
    await startHub();
    const restarted = await moon.launch();
    await expect
      .poll(async () => (await status(restarted.app)).problem, slow)
      .toMatch(/older device list/);
    expect(await list(restarted.app)).toEqual([]);
    expect((await restarted.app.client.call("phones.letIn", approval)).state).toBe("failed");
  });

  test("switching off previews the loss, keeping makes a line ordinary, changing hubs clears the others", async () => {
    const { app, hub, caller, approval, seed } = await setup();
    const moon = await joined(app, "moon");
    const sun = await joined(app, "sun");
    await caller.client.call("hub.approveDevice", approval);
    for (const one of [moon, sun]) {
      await one.app.client.call("hub.switchDevices", { hub, on: true });
      await expect.poll(() => list(one.app), slow).toHaveLength(1);
    }
    installProgram(moon.home, entryPath, moon.data);
    const active = await holder(seed, moon.own).attach();
    const change = await active.client.call("savedSettings.put", {
      settings: [{ name: "hub.computer", value: null, stamp: newStamp() }],
    });
    expect(change.refused).toMatchObject([
      { name: "hub.computer", reason: expect.stringContaining("Pixel") },
    ]);
    const off = { hub, on: false };
    expect(await active.client.call("hub.switchDevices", { ...off, keep: [] })).toMatchObject({
      done: false,
      affected: [{ key: approval.key, connected: true }],
    });
    expect(
      await active.client.call("hub.switchDevices", { ...off, keep: [approval.key] }),
    ).toMatchObject({ done: true });
    expect((await status(moon.app)).affected).toEqual([]);
    await expect
      .poll(
        async () => (await status(app)).computers.find((c) => c.computer === moon.computer)?.on,
        slow,
      )
      .toBe(false);
    expect(await list(sun.app)).toHaveLength(1);
    await chooseHub(sun.app, moon.computer);
    expect(await list(sun.app)).toEqual([]);
    expect((await status(sun.app)).enabledFor).toBeNull();
    await app.client.call("hub.removeDevice", { key: approval.key });
    await active.client.call("ping", {});
    await caller.client.call("hub.approveDevice", approval);
    expect((await status(app)).list?.removed).toEqual([]);
    await chooseHub(app, null);
    expect(await list(app)).toHaveLength(1);
  });

  test("removing a computer withdraws only the lines the hub supplied", async () => {
    const { app, hub, caller, approval } = await setup();
    const moon = await joined(app, "moon");
    await moon.app.client.call("hub.switchDevices", { hub, on: true });
    await caller.client.call("hub.approveDevice", approval);
    await expect.poll(() => list(moon.app), slow).toHaveLength(1);
    const off = { hub, on: false };
    expect(await moon.app.client.call("hub.switchDevices", off)).toMatchObject({ done: false });
    expect(await moon.app.client.call("hub.switchDevices", { ...off, keep: [] })).toMatchObject({
      done: true,
    });
    expect(await list(moon.app)).toEqual([]);
    await moon.app.client.call("hub.switchDevices", { hub, on: true });
    await expect.poll(() => list(moon.app), slow).toHaveLength(1);
    await app.client.call("hub.remove", { computer: moon.computer, name: "moon" });
    await expect.poll(() => list(moon.app), slow).toEqual([]);
    expect((await status(moon.app)).enabledFor).toBeNull();
  });
});
