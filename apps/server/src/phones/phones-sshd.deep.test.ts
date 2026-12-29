import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PhoneByHand } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { entryPath } from "../paths.ts";
import { connect, dataDir, home, root, start, stop } from "../test-session-server.ts";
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
  registerPhoneHooks,
  withoutSshd,
} from "./test-phones-sshd.ts";

describe.skipIf(withoutSshd)("phones over a real SSH server", { timeout: 60_000 }, () => {
  registerPhoneHooks();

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
      currentId: null,
      byHand: [{ id: expect.any(Number), name: "Pixel 11", key }],
    });
    phone.close();
    await byHand((phones) => phones.length === 0);
    expect(keys()).toBe(lines);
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
