import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import { maxHubPrograms } from "../phones/program.ts";
import { holder, keys, registerPhoneHooks, sshd, withoutSshd } from "../phones/test-phones-sshd.ts";
import { publicKeyOf } from "../phones/key-lines.ts";
import { connect, root } from "../test-session-server.ts";
import { deliver, keyFile, knownHosts, knownHostsFile, type WayToHub } from "./courier.ts";
import { lineCommand } from "./line-command.ts";
import { link, received, registerOtherHooks, startOther } from "./test-hub-other.ts";
import { admit, chooseHub, serverId, startHub } from "./test-hub-sshd.ts";
import { joinAt, registerTailscaleHooks, tailscale } from "./test-hub-tailscale.ts";

const lampId = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const slow = { timeout: 20_000 };
const nothing = `${JSON.stringify({ notices: [] })}\n`;

describe.skipIf(withoutSshd)("a hub behind Tailscale SSH", { timeout: 90_000 }, () => {
  registerPhoneHooks();
  registerOtherHooks();
  registerTailscaleHooks();

  test("a computer hands its notices over, and one that was removed is refused by the hub", async () => {
    await startHub();
    const app = await connect();
    await app.client.call("hub.subscribe", {});
    const other = await startOther();
    const hub = await serverId(app);
    for (const one of [app, other.app]) await chooseHub(one, hub);
    await app.client.call("hub.follow", {});
    const computer = await joinAt(app, other.app, [tailscale.port]);
    await expect.poll(async () => (await link(other.app))?.state, slow).toBe("reached");
    expect(tailscale.commands.every((command) => command.startsWith("sh -c '"))).toBe(true);

    const line = / hub-take ([0-9a-f]{32})/.exec(keys())![1]!;
    const own = /command="([^"]*)" ssh-ed25519 \S+ whaleshark-hub/.exec(keys())![1]!;
    await app.client.call("hub.remove", { computer, name: "Lamp" });
    expect(keys()).not.toContain(line);
    const device = holder(undefined, tailscale);
    const kept = await device.run(own, { input: nothing });
    expect(kept.stdout).toBe("WHALESHARK-HUB 1 gone\n");
    await chooseHub(other.app, null);
    expect(received(app)).toEqual([]);
  });

  test.each([
    ["check", /confirm this computer in a browser.*"accept".*tailscale set --ssh=false/],
    ["refuse", /Tailscale SSH on the hub does not let this computer in/],
  ] as const)("names Tailscale SSH as the cause when its rule says %s", async (rule, words) => {
    tailscale.rule = rule;
    await startHub();
    const app = await connect();
    const other = await startOther();
    for (const one of [app, other.app]) await chooseHub(one, await serverId(app));
    await joinAt(app, other.app, [tailscale.port]);
    await expect.poll(async () => (await link(other.app))?.state, slow).toBe("failed");
    expect((await link(other.app))?.message).toMatch(words);
    expect(tailscale.commands).toEqual([]);
  });

  test("a computer finds the hub at home and away, and begins at the address that worked last", async () => {
    await startHub();
    const app = await connect();
    await chooseHub(app, await serverId(app));
    const folder = join(root, "key-of-lamp");
    mkdirSync(folder, { mode: 0o700 });
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", join(folder, keyFile)]);
    const publicHalf = execFileSync("cut", ["-d ", "-f2", join(folder, `${keyFile}.pub`)], {
      encoding: "utf8",
    }).trim();
    const { user } = await admit(app, lampId, publicKeyOf(publicHalf));

    let calls = 0;
    const silent = createServer(() => calls++);
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    const at = (port: number) => ({ address: "127.0.0.1", port });
    const quiet = at((silent.address() as { port: number }).port);
    const [home, away] = [at(sshd.port), at(tailscale.port)];
    const hostKeys = [sshd.hostKey, tailscale.hostKey].map((key) => {
      const [type = "", encoded = ""] = key.split(" ");
      return { type, encoded };
    });
    writeFileSync(join(folder, knownHostsFile), knownHosts({ hostKeys }));
    const way: WayToHub = {
      user,
      folder,
      addresses: [quiet, home, away],
      worked: (address) => {
        way.addresses = [address, ...way.addresses.filter((other) => other !== address)];
      },
    };
    const { signal } = new AbortController();
    try {
      expect(await deliver(way, [], signal)).toBe("taken");
      expect([way.addresses, calls]).toEqual([[home, quiet, away], 1]);
      expect(tailscale.commands).toEqual([]);
      sshd.stop();
      const left = Date.now();
      expect(await deliver(way, [], signal)).toBe("taken");
      expect(Date.now() - left).toBeLessThan(9000);
      expect([way.addresses, calls]).toEqual([[away, home, quiet], 2]);
      expect(await deliver(way, [], signal)).toBe("taken");
      expect([tailscale.commands.length, calls]).toEqual([2, 2]);
      tailscale.rule = "refuse";
      expect(await deliver(way, [], signal)).toBe("tailscale-refused");
    } finally {
      silent.close();
    }
  });

  test("the hub counts the programs of a computer as it does with its own SSH server", async () => {
    await startHub();
    const app = await connect();
    await chooseHub(app, await serverId(app));
    const lamp = holder(undefined, tailscale);
    await admit(app, lampId, Buffer.from(lamp.publicKey).toString("base64"));
    const command = lineCommand(lamp.sshKey, "hub-take");
    const hold = () => lamp.spawn([], command);
    let held = Array.from({ length: maxHubPrograms }, hold);
    const ask = async () => (await lamp.run(command, { input: nothing })).stdout;
    const askWhileHeld = () => {
      held = held.map((one) => (one.exitCode === null ? one : hold()));
      return ask();
    };
    await expect.poll(askWhileHeld, slow).toBe("WHALESHARK-HUB 1 busy\n");
    for (const one of held) one.stdin?.end(nothing);
    await expect.poll(ask, slow).toBe("WHALESHARK-HUB 1 taken\n");
  });
});
