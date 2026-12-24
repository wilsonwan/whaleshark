import { createHash, randomBytes } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import { holder, registerPhoneHooks, withoutSshd } from "../phones/test-phones-sshd.ts";
import type { KeyHolder } from "../phones/test-sshd.ts";
import { connect, dataDir, stop } from "../test-session-server.ts";
import { reachSocketName } from "./program.ts";
import { chooseItself, serverId, startHub } from "./test-hub-sshd.ts";
import { joined, reachable, registerReachHooks, slow, through } from "./test-reach-sshd.ts";

function talk(device: KeyHolder, args: string[], command: string) {
  const child = device.spawn(args, command);
  const said = { text: "", errors: "", ended: false };
  child.stdout!.on("data", (chunk: Buffer) => (said.text += chunk.toString()));
  child.stderr!.on("data", (chunk: Buffer) => (said.errors += chunk.toString()));
  child.once("close", () => (said.ended = true));
  return { said, write: (text: string) => void child.stdin!.write(text) };
}

const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

describe.skipIf(withoutSshd)("Computers reached through the hub", { timeout: 90_000 }, () => {
  registerPhoneHooks();
  registerReachHooks();

  test("a device signs in to each computer through the hub, until that is taken away", async () => {
    let hub = await startHub();
    let app = await connect();
    await chooseItself(app);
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
});
