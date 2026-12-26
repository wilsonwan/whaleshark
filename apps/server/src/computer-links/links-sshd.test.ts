import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import { hubLeadWord } from "../hub/program.ts";
import { reachable, registerReachHooks, slow } from "../hub/test-reach-sshd.ts";
import { chooseItself, serverId, startHub } from "../hub/test-hub-sshd.ts";
import { holder, registerPhoneHooks, withoutSshd } from "../phones/test-phones-sshd.ts";
import { connect, root } from "../test-session-server.ts";
import {
  admitTo,
  lineOpens,
  linkKeys,
  linksOf,
  linkTo,
  press,
  threeComputers,
} from "./test-links-sshd.ts";

const greeting = '{"link":1}\n';

describe.skipIf(withoutSshd)("Linked computers", { timeout: 90_000 }, () => {
  registerPhoneHooks();
  registerReachHooks();

  test("nothing is shared at first, and a person sets how much a computer takes", async () => {
    await startHub();
    const app = await connect();
    const state = () => linksOf({ app });
    const { atOnce } = await state();
    expect(await state()).toMatchObject({ shares: false, turn: "normal" });
    expect(atOnce).toEqual({ bySize: expect.any(Number) });
    await chooseItself(app);
    const hub = await serverId(app);
    const elsewhere = `${"9".repeat(8)}-0000-4000-8000-000000000000`;
    await expect(press({ app }, elsewhere, { shares: true })).rejects.toThrow("Another hub");
    await press({ app }, hub, { shares: true, turn: "less", atOnce: 3 });
    const set = { shares: true, turn: "less" };
    expect(await state()).toMatchObject({ ...set, atOnce: { ...atOnce, chosen: 3 } });
    await press({ app }, hub, { atOnce: null });
    expect(await state()).toMatchObject({ ...set, atOnce });
  });

  test("a person's app hears where a new session has room, only on a computer that shares", async () => {
    await startHub("phones-agents");
    const app = await connect();
    await chooseItself(app);
    const hub = await serverId(app);
    const path = join(root, "atlas");
    mkdirSync(path);
    const { project } = await app.client.call("projects.add", { path });
    const choose = (change: object = {}) =>
      app.client.call("computerLinks.choose", {
        hub,
        ticket: "0d5f7a1c",
        project: project.id,
        agent: "fake",
        among: [hub],
        ...change,
      });
    await expect(choose()).rejects.toThrow("does not share");
    await press({ app }, hub, { shares: true });
    expect(await choose()).toEqual({ state: "chosen", computer: hub });
    expect(await choose({ agent: "nobody" })).toMatchObject({ state: "none" });
    await expect(choose({ project: "gone" })).rejects.toThrow("No project");
    await press({ app }, hub, { turn: "never" });
    expect(await choose()).toMatchObject({
      state: "none",
      message: expect.stringContaining("never chosen by itself"),
    });
  });

  test("nothing is linked before both switches are on, and off ends it on both sides", async () => {
    await startHub();
    const { hub, lamp, desk } = await threeComputers();
    expect(await linksOf(lamp)).toMatchObject({ uses: false, takes: false, to: [], from: [] });
    await expect(admitTo(lamp, desk, hub)).rejects.toThrow(/may not use other computers/);
    await press(lamp, hub, { uses: true });
    await expect(admitTo(lamp, desk, hub)).rejects.toThrow(/takes no work from others/);
    await press(desk, hub, { takes: true });

    await linkTo(lamp, desk, hub);
    await lineOpens(lamp, desk);
    expect((await linksOf(desk)).from).toMatchObject([{ computer: lamp.computer }]);
    expect(linkKeys(desk)).toHaveLength(1);
    const key = join(root, "lamp-data/links", desk.computer, "key");
    expect(statSync(key).mode & 0o777).toBe(0o600);

    await press(desk, hub, { takes: false });
    expect(linkKeys(desk)).toEqual([]);
    await expect.poll(async () => (await linksOf(lamp)).to, slow).toEqual([]);
    expect(existsSync(key)).toBe(false);

    await press(desk, hub, { takes: true });
    await linkTo(lamp, desk, hub);
    await lineOpens(lamp, desk);
    await press(lamp, hub, { uses: false });
    expect(existsSync(key)).toBe(false);
    await expect.poll(async () => (await linksOf(desk)).from, slow).toEqual([]);
    expect(linkKeys(desk)).toEqual([]);
  });

  test("the key opens the line and nothing else, and not after the link ended", async () => {
    await startHub();
    const { hub, lamp, desk } = await threeComputers();
    await press(desk, hub, { takes: true });
    const thief = holder(undefined, desk.own);
    const admitted = await desk.app.client.call("computerLinks.admit", {
      hub,
      computer: lamp.computer,
      name: "Lamp",
      key: Buffer.from(thief.publicKey).toString("base64"),
    });
    expect(admitted.state).toBe("admitted");
    const opened = 'WHALESHARK-HUB 1 open\n{"is":"open","link":1,"moves":true}\n';
    const said = async (command: string | undefined, input: string) =>
      (await thief.run(command, { input })).stdout.replace(/^\{"is":"at",.*\n/m, "");
    for (const command of ["link", "id", "hub-take", "attach", "sh -c 'echo ran'", undefined])
      expect(await said(command, greeting)).toBe(opened);
    const forward = await thief.run(undefined, { args: ["-W", `127.0.0.1:${desk.own.port}`] });
    expect([forward.code, forward.stdout]).toEqual([255, ""]);
    expect(await said("link", `${greeting}{"do":"start"}\n`)).toBe(opened);

    const args = await thief.open(join(root, "thief.sock"));
    await press(desk, hub, { takes: false });
    expect((await thief.run("link", { args, input: greeting })).stdout).not.toContain('"open"');
    expect((await thief.run("link", { input: greeting })).stderr).toMatch(/Permission denied/);
  });

  test("the hub leads where there is no direct way, and only to the computer with the right host key", async () => {
    await startHub();
    const { app, hub, lamp, desk } = await threeComputers();
    await reachable(app, lamp.computer, desk.computer);
    await press(lamp, hub, { uses: true });
    await press(desk, hub, { takes: true });
    await linkTo(lamp, desk, hub, { isFar: true, hostKey: lamp.own.hostKey });
    await expect.poll(async () => (await linksOf(lamp)).to[0]?.state, slow).toBe("other-key");
    expect((await linksOf(desk)).from[0]?.lastAt).toBeNull();

    await linkTo(lamp, desk, hub, { isFar: true });
    await lineOpens(lamp, desk);
    expect((await linksOf(desk)).from[0]?.lastAt).not.toBeNull();
    await app.client.call("hub.remove", { computer: lamp.computer, name: "Lamp" });
    await expect.poll(async () => (await linksOf(lamp)).to[0]?.state, slow).toBe("unreachable");
  });

  test("the hub leads only a computer that joined, and only to another one", async () => {
    await startHub();
    const { app, lamp, desk } = await threeComputers();
    await reachable(app, lamp.computer, desk.computer);
    const member = holder();
    const own = "9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    const key = Buffer.from(member.publicKey).toString("base64");
    await app.client.call("hub.admit", { computer: own, name: "Member", key });
    const ask = async (line: string) =>
      (await member.run(hubLeadWord, { input: line })).stdout.split("\n").slice(1);
    const to = (computer: string) => `${JSON.stringify({ lead: computer })}\n`;
    expect(await ask(to(own))).toEqual([""]);
    expect(await ask(`{"lead":"../x"}\n`)).toEqual([""]);
    expect((await ask(to("0".repeat(8) + own.slice(8))))[0]).toBe('{"lead":"not_found"}');
    await app.client.call("hub.remove", { computer: own, name: "Member" });
    expect((await member.run(hubLeadWord, { input: to(desk.computer) })).stderr).toMatch(
      /Permission denied/,
    );
  });

  test("a computer that was away when its link was ended does not get it back by itself", async () => {
    await startHub();
    const { hub, lamp, desk } = await threeComputers();
    await press(lamp, hub, { uses: true });
    await press(desk, hub, { takes: true });
    await linkTo(lamp, desk, hub);
    await lineOpens(lamp, desk);
    await desk.app.client.call("computerLinks.end", { computer: lamp.computer, out: true });
    expect(await linksOf(desk)).toMatchObject({ takes: true, from: [], out: [lamp.computer] });
    await expect.poll(async () => (await linksOf(lamp)).to, slow).toEqual([]);
    await expect(admitTo(lamp, desk, hub)).rejects.toThrow(/A person ended the link/);
    await desk.app.client.call("computerLinks.allow", { computer: lamp.computer });
    await linkTo(lamp, desk, hub);
    await lineOpens(lamp, desk);
  });
});
