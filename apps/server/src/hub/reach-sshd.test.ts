import { encodeStreamControl, preamble } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { holder, registerPhoneHooks, withoutSshd } from "../phones/test-phones-sshd.ts";
import { connect } from "../test-session-server.ts";
import { hubReachWord } from "./program.ts";
import { chooseItself, serverId, startHub } from "./test-hub-sshd.ts";
import { joined, reachable, registerReachHooks, state, through } from "./test-reach-sshd.ts";
import { strangerId } from "./test-reach.ts";

const opened = "WHALESHARK-HUB 1 open\n";

describe.skipIf(withoutSshd)("Computers reached through the hub", { timeout: 90_000 }, () => {
  registerPhoneHooks();
  registerReachHooks();

  test("the key of a computer keeps its own line and opens nothing at another", async () => {
    await startHub();
    const app = await connect();
    await chooseItself(app);
    await app.client.call("hub.reach", { hub: await serverId(app), on: true });
    const lamp = await joined(app, "lamp");
    await reachable(app, lamp.computer);
    const thief = holder();
    const key = Buffer.from(thief.publicKey).toString("base64");
    await app.client.call("hub.admit", { computer: strangerId, name: "Thief", key });

    const line = Buffer.from('{"reach":1}\n');
    const answers = new Set<string>();
    for (const computer of [lamp.computer, strangerId, "9".repeat(8) + strangerId.slice(8)]) {
      const wide = encodeStreamControl({ type: "open-computer", stream: 1, computer });
      const early = await thief.run(hubReachWord, { input: Buffer.from(wide) });
      expect(early.stdout).toBe(opened);
      const late = await thief.run(hubReachWord, { input: Buffer.concat([line, preamble, wide]) });
      answers.add(late.stdout);
    }
    const ssh = encodeStreamControl({ type: "open-ssh", stream: 1 });
    const late = await thief.run(hubReachWord, { input: Buffer.concat([line, preamble, ssh]) });
    answers.add(late.stdout);
    expect(answers.size).toBe(1);
    expect([...answers][0]).not.toContain(lamp.computer);

    for (const word of [` ${hubReachWord}`, `${hubReachWord} ${lamp.computer}`, "reach.sock"])
      expect((await thief.run(word, { input: line })).stdout, word).toBe(
        "WHALESHARK-HUB 1 invalid\n",
      );
    const forward = ["-W", `127.0.0.1:${lamp.own.port}`];
    const forwarded = await thief.run(undefined, { args: forward });
    expect([forwarded.code, forwarded.stdout]).toEqual([255, ""]);
    expect((await state(app)).reach?.computers).toEqual([lamp.computer]);
    const way = await through(lamp.computer);
    expect((await lamp.device.run("echo here", { args: way.args })).stdout).toBe("here\n");
  });
});
