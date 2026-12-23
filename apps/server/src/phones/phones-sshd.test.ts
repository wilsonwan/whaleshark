import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PhoneByHand } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { entryPath } from "../paths.ts";
import { connect, dataDir, home, root, start, stop } from "../test-session-server.ts";
import { withTimeout } from "../test-support.ts";
import { encodedKey, phoneLineText } from "./key-lines.ts";
import { installProgram } from "./test-sshd.ts";
import {
  change,
  holder,
  keys,
  keysPath,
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

  test("a phone whose line came without a code is listed by the name it tells", async () => {
    await start("phones");
    installProgram(home, entryPath, dataDir);
    const app = await connect();
    const phone = holder();
    const id = "ab".repeat(16);
    writeFileSync(keysPath, `${mine}\n${phoneLineText(id, phone.publicKey)}\n`);
    const attached = await phone.attach();
    await attached.client.call("phones.introduce", { name: "Pixel 11" });
    await app.client.call("phones.introduce", { name: "Not a phone" });
    const [entry, ...rest] = await list(app);
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ id, name: "Pixel 11", connected: true });
    expect(entry!.addedAt).toBeGreaterThan(0);
  });

  test("a phone whose key was copied by hand shows while it is connected, and its line stays", async () => {
    await start("phones");
    installProgram(home, entryPath, dataDir);
    const app = await connect();
    const phone = holder();
    const key = Buffer.from(phone.publicKey).toString("base64");
    const lines = `${mine}\nssh-ed25519 ${encodedKey(phone.publicKey)} whaleshark-Pixel-11\n`;
    writeFileSync(keysPath, lines);
    expect(await list(app)).toEqual([]);
    const byHand = (check: (phones: PhoneByHand[]) => boolean) =>
      app.waitForChange(() => {
        const event = app.events.findLast(({ name }) => name === "phones.changed");
        if (event?.name !== "phones.changed" || !check(event.data.byHand ?? [])) return undefined;
        return event.data;
      }, 15_000);
    const attached = await phone.attach();
    await attached.client.call("phones.introduce", { name: "Pixel 11", key });
    expect(await byHand((phones) => phones[0]?.name === "Pixel 11")).toEqual({
      phones: [],
      byHand: [{ id: expect.any(Number), name: "Pixel 11", key }],
    });
    phone.close();
    await byHand((phones) => phones.length === 0);
    expect(keys()).toBe(lines);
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

  test("a phone that leaves, a closed dialog and a lost app each end the code", async () => {
    await start("phones");
    const app = await connect();
    const left = await makeCode(app);
    const ask = scan(left).ask(holder().publicKey, "Pixel");
    await ask.status("waiting");
    ask.leave();
    await change(app, "left");
    await ask.ended;

    const closed = await makeCode(app);
    await app.client.call("phones.cancel", { pairing: closed.pairing });
    expect((await scan(closed).run("pair")).stderr).toMatch(/Permission denied/);

    const lost = await makeCode(app);
    app.close();
    await expect.poll(keys).toBe(mine);
    expect((await scan(lost).run("pair")).stderr).toMatch(/Permission denied/);
  });

  test("a code from before the server was killed is dead after it starts again", async () => {
    const server = await start("phones");
    const app = await connect();
    const phone = holder();
    await letIn(app, phone);
    const code = await makeCode(app);
    expect(keys()).toContain("whaleshark-pair");
    server.child.kill("SIGKILL");
    await server.exited;
    const ask = scan(code).ask(holder().publicKey, "Pixel");
    await ask.status("not-running");
    await start("phones");
    expect(keys()).not.toContain("whaleshark-pair");
    expect((await scan(code).run("pair")).stderr).toMatch(/Permission denied/);
    expect(await list(await connect())).toMatchObject([{ name: "Pixel" }]);
    expect((await phone.run("echo in")).stdout).toBe("in\n");
  });

  test("a phone that waits is told when the server stops", async () => {
    const server = await start("phones");
    const app = await connect();
    const ask = scan(await makeCode(app)).ask(holder().publicKey, "Pixel");
    await ask.status("waiting");
    await stop(server);
    await ask.status("closed");
    expect(keys()).toBe(mine);
  });

  test("a phone stays in when the server is updated, rolled back, and updated again", async () => {
    const server = await start("phones");
    installProgram(home, entryPath, dataDir);
    const app = await connect();
    const phone = holder();
    await letIn(app, phone);
    await phone.attach();
    await change(app, "connected");
    expect(await list(app)).toMatchObject([{ connected: true }]);
    await stop(server);

    // A program from before phones: its attach does not name the phone.
    const old = join(root, "old.mjs");
    writeFileSync(
      old,
      `delete process.env.WHALESHARK_PHONE;\nawait import(${JSON.stringify(entryPath)});\n`,
    );
    installProgram(home, old, dataDir);
    const oldServer = await start("sessions");
    await (await phone.attach()).client.call("ping", {});
    await stop(oldServer);
    expect((await phone.run("echo still in")).stdout).toBe("still in\n");

    installProgram(home, entryPath, dataDir);
    await start("phones");
    await (await phone.attach()).client.call("ping", {});
    expect(await list(await connect())).toMatchObject([{ name: "Pixel", connected: true }]);
  });
});
