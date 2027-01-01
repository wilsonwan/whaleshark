import { offersAgent } from "../test-acp-offers.ts";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import { entryPath } from "../paths.ts";
import { connect, dataDir, home, root, start } from "../test-session-server.ts";
import { withTimeout } from "../test-support.ts";
import { installProgram } from "./test-sshd.ts";
import {
  change,
  holder,
  keys,
  letIn,
  list,
  makeCode,
  mine,
  scan,
  sshd,
  registerPhoneHooks,
  withoutSshd,
} from "./test-phones-sshd.ts";

describe.skipIf(withoutSshd)("phones over a real SSH server", { timeout: 60_000 }, () => {
  registerPhoneHooks();
  test("a phone answers an added agent terminal while the desktop cannot", async () => {
    await start("phones");
    installProgram(home, entryPath, dataDir);
    const desktop = await connect();
    const device = holder();
    await letIn(desktop, device);
    const phone = await device.attach();
    const agent = (await desktop.client.call("agents.acp", offersAgent(home))).id!;
    const { run } = await phone.client.call("agents.setupStart", {
      agent,
      action: "signIn",
      acpMethod: "login",
    });
    await expect
      .poll(
        () =>
          phone.events.some(
            (e) => e.name === "agents.setupOutput" && e.data.text.includes("Account code"),
          ),
        { timeout: 10000 },
      )
      .toBe(true);
    expect(desktop.events.some((e) => e.name === "agents.setupOutput")).toBe(false);
    await expect(
      desktop.client.call("agents.setupInput", { run: run.id, text: "1234" }),
    ).rejects.toThrow();
    await phone.client.call("agents.setupInput", { run: run.id, text: "1234" });
    await desktop.waitForEvent(
      (e) =>
        e.name === "agents.setupChanged" &&
        e.data.run.id === run.id &&
        e.data.run.state === "succeeded",
    );
  });

  test("signing out two other devices leaves the caller connected and makes a code unusable", async () => {
    await start("phones");
    installProgram(home, entryPath, dataDir);
    const app = await connect();
    const [here, lost, desk] = [holder(), holder(), holder()];
    await letIn(app, here, "Here");
    await letIn(app, lost, "Other");
    await letIn(app, desk, "Other");
    const caller = await here.attach();
    const others = [await lost.attach(), await desk.attach()];
    for (const other of others) await other.client.call("ping", {});
    const before = await caller.client.call("phones.subscribe", {});
    expect(before.currentId).toBe(before.phones[0]!.id);
    expect(before.phones.map((d) => d.connected)).toEqual([true, true, true]);
    const unused = scan(await makeCode(app));
    expect(await caller.client.call("phones.signOutOthers", {})).toEqual({
      removed: 2,
      keyElsewhere: false,
      keptByHub: 0,
    });
    await withTimeout(
      Promise.all(others.map((other) => other.ended)),
      10_000,
      "both devices to disconnect",
    );
    await change(app, "expired");
    for (const revoked of [lost, desk, unused]) {
      expect((await revoked.run("true")).stderr).toMatch(/Permission denied/);
    }
    expect(await list(app)).toMatchObject([{ id: before.currentId, connected: true }]);
    await caller.client.call("ping", {});
    expect((await here.run("true")).code).toBe(0);
  });

  test("a phone is let in, connects, is listed, and is removed while it is connected", async () => {
    await start("phones");
    installProgram(home, entryPath, dataDir);
    const app = await connect();
    expect(await list(app)).toEqual([]);
    const phone = holder();
    expect((await phone.run("true")).stderr).toMatch(/Permission denied/);

    const code = await makeCode(app);
    expect(code.addresses).toMatchObject([{ address: "127.0.0.1", port: sshd.port }]);
    const ask = scan(code).ask(phone.publicKey, "Pixel\r\nssh-rsa EVIL");
    const asked = await change(app, "asked");
    expect(asked.name).toBe("Pixel ssh-rsa EVIL");
    expect(asked.number).toMatch(/^\d{6}$/);
    await ask.status("waiting");
    expect(keys()).toBe(mine);
    await app.client.call("phones.answer", { pairing: code.pairing, letIn: true });
    await ask.status("let-in");

    const attached = await phone.attach();
    expect(await change(app, "connected")).toMatchObject({ name: "Pixel ssh-rsa EVIL" });
    const [entry] = await list(app);
    expect(entry).toMatchObject({ name: "Pixel ssh-rsa EVIL", connected: true });
    expect(entry!.lastConnectedAt).toBeGreaterThan(0);
    await attached.client.call("ping", {});

    expect(keys()).not.toContain("EVIL");
    expect(await app.client.call("phones.remove", { id: entry!.id })).toEqual({
      keyElsewhere: false,
    });
    await withTimeout(attached.ended, 10_000, "the phone's connection to end");
    expect((await phone.run("true")).stderr).toMatch(/Permission denied/);
    expect(await list(app)).toEqual([]);
    expect(keys()).toBe(mine);
  });

  test("after Remove, an open connection that ran nothing runs no command", async () => {
    await start("phones");
    const app = await connect();
    const [removed, other] = [holder(), holder()];
    await letIn(app, removed, "one");
    await letIn(app, other, "two");
    const args = await removed.open(join(root, "one.sock"));
    const otherArgs = await other.open(join(root, "two.sock"));
    expect((await removed.run("echo in", { args })).stdout).toBe("in\n");
    const { id } = (await list(app)).find(({ name }) => name === "one")!;
    await app.client.call("phones.remove", { id });
    expect(await removed.run("echo in", { args })).toEqual({
      code: 77,
      stdout: "",
      stderr: "This phone is no longer let in.\n",
    });
    expect((await other.run("echo in", { args: otherArgs })).stdout).toBe("in\n");
  });

  test("Remove ends the whole SSH connection of the phone, and no other", async () => {
    await start("phones");
    installProgram(home, entryPath, dataDir);
    const app = await connect();
    const open = async (name: string) => {
      const phone = holder();
      await letIn(app, phone, name);
      const shared = ["-S", join(root, `${name}.sock`)];
      const connection = phone.spawn([...shared, "-M", "-N"]);
      const ended = new Promise<void>((resolve) => connection.once("close", () => resolve()));
      const again = () => phone.run("echo in", { args: shared });
      await expect
        .poll(async () => (await phone.run(undefined, { args: [...shared, "-O", "check"] })).code)
        .toBe(0);
      return { phone, shared, ended, again };
    };
    const [attached, busy, other] = [await open("one"), await open("two"), await open("three")];
    for (const { phone, shared } of [attached, other])
      await (await phone.attach(shared)).client.call("ping", {});
    const command = busy.phone.spawn(busy.shared, "echo on; cat");
    await new Promise((resolve) => command.stdout?.once("data", resolve));
    expect(await list(app)).toMatchObject([
      { name: "one", connected: true },
      { name: "two", connected: false },
      { name: "three", connected: true },
    ]);

    for (const [index, removed] of [attached, busy].entries()) {
      expect((await removed.again()).stdout).toBe("in\n");
      const phone = (await list(app)).find(({ name }) => name === ["one", "two"][index])!;
      await app.client.call("phones.remove", { id: phone.id });
      await withTimeout(removed.ended, 10_000, "the SSH connection to end");
      const after = await removed.again();
      expect(after.code).toBe(255);
      expect(after.stdout).toBe("");
    }
    expect((await other.again()).stdout).toBe("in\n");
    expect(await list(app)).toMatchObject([{ name: "three", connected: true }]);
  });

  test("a refused phone is told, and its key does not work", async () => {
    await start("phones");
    const app = await connect();
    const code = await makeCode(app);
    const phone = holder();
    const ask = scan(code).ask(phone.publicKey, "Pixel");
    await ask.status("waiting");
    await app.client.call("phones.answer", { pairing: code.pairing, letIn: false });
    await ask.status("refused");
    expect((await phone.run("true")).stderr).toMatch(/Permission denied/);
    expect(keys()).toBe(mine);
  });
});
