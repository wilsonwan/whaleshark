import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import { registerPhoneHooks, withoutSshd } from "../phones/test-phones-sshd.ts";
import { connect, root } from "../test-session-server.ts";
import { addDocs, docs, registerDocsHooks } from "./test-hub-mcp-sshd.ts";
import { registerOtherHooks, startOther } from "./test-hub-other.ts";
import { chooseHub, chooseItself, serverId, startHub } from "./test-hub-sshd.ts";
import { joinAt, registerTailscaleHooks, tailscale } from "./test-hub-tailscale.ts";
import { joined, reachable, registerReachHooks, slow, state, through } from "./test-reach-sshd.ts";

const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

describe.skipIf(withoutSshd)("a hub behind Tailscale SSH", { timeout: 90_000 }, () => {
  registerPhoneHooks();
  registerDocsHooks();
  registerOtherHooks();
  registerReachHooks();
  registerTailscaleHooks();

  test("a computer that has only the tailnet uses all that the hub offers, until it is removed", async () => {
    await startHub();
    const app = await connect();
    await chooseItself(app);
    await app.client.call("hub.reach", { hub: await serverId(app), on: true });
    await app.client.call("guests.switch", { on: true });
    await addDocs(app, null);
    const lamp = await joined(app, "lamp", (hubApp, one, name) =>
      joinAt(hubApp, one, [tailscale.port], name),
    );
    await reachable(app, lamp.computer);
    const way = await through(lamp.computer);
    const large = randomBytes(20_000_000);
    writeFileSync(join(lamp.home, "large"), large);
    const [down, up] = await Promise.all([
      lamp.device.run('cat "$HOME/large"', { args: way.args }),
      lamp.device.run('cat > "$HOME/copy"; echo done', { args: way.args, input: large }),
    ]);
    expect(hash(Buffer.from(down.stdout, "latin1"))).toBe(hash(large));
    expect(up.stdout).toBe("done\n");
    expect(hash(readFileSync(join(lamp.home, "copy")))).toBe(hash(large));

    const desk = await startOther();
    await chooseHub(desk.app, await serverId(app));
    const computer = await joinAt(app, desk.app, [tailscale.port], "Desk");
    const { client } = desk.app;
    const { project } = await client.call("projects.add", { path: join(root, "project") });
    await client.call("projects.setTrust", { project: project.id, trust: "trusted" });
    const { session } = await client.call("sessions.start", { project: project.id, agent: "fake" });
    await client.call("sessions.send", { session: session.id, text: "tools-relay" });
    await expect
      .poll(() => docs.received.map(({ body }) => body?.method), slow)
      .toContain("tools/list");
    await expect
      .poll(async () => (await state(desk.app)).mcpHere, slow)
      .toMatchObject({ state: "open", servers: [{ name: "tickets", status: "ok" }] });

    const lent = { session: session.id, name: "Kim", scope: "all" } as const;
    const { loan } = await client.call("guests.lend", lent);
    await app.client.call("guests.make", {
      session: loan.session,
      name: loan.name,
      scope: loan.scope,
      lasts: loan.lasts,
      suggest: false,
      files: false,
      from: { computer, loan: loan.id },
    });
    expect(desk.server.stderr()).toMatch(/Lending sessions to the hub: open/);

    for (const [id, name] of [
      [lamp.computer, "lamp"],
      [computer, "Desk"],
    ] as const)
      await app.client.call("hub.remove", { computer: id, name });
    const refused = /^(gone|refused)$/;
    await expect.poll(async () => (await state(app)).reach?.computers, slow).toEqual([]);
    await expect.poll(async () => (await state(lamp.app)).reachHere?.state, slow).toMatch(refused);
    await desk.server.waitForLog(/Lending sessions to the hub: off/);
    await desk.server.waitForLog(/Handing notices to the hub: gone/);
  });
});
