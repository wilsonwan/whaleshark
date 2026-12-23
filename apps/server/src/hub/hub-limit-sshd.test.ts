import { chmodSync, statSync, writeFileSync } from "node:fs";
import { describe, expect, test } from "vite-plus/test";
import { connect, start, stop } from "../test-session-server.ts";
import type { ProtocolClient } from "../test-support.ts";
import {
  holder,
  keys,
  keysPath,
  mine,
  registerPhoneHooks,
  sshd,
  withoutSshd,
} from "../phones/test-phones-sshd.ts";
import { maxHubPrograms } from "../phones/program.ts";
import { sshPortVariable } from "../phones/test-sshd.ts";

const [lampId, deskId] = [
  "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  "1a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
];
const line = (state: string) => `WHALESHARK-HUB 1 ${state}\n`;
const nothing = `${JSON.stringify({ notices: [] })}\n`;

async function startHub() {
  const server = await start("phones", { [sshPortVariable]: String(sshd.port) });
  return { server, app: await connect() };
}

async function chooseItself(app: ProtocolClient): Promise<void> {
  const { entities } = await app.client.call("directory.subscribe", {});
  const machine = entities.find(({ kind }) => kind === "machine");
  if (machine?.kind !== "machine") throw new Error("The directory has no machine");
  const stamp = { at: Date.now(), count: 1, by: "test" };
  await app.client.call("savedSettings.put", {
    settings: [{ name: "hub.computer", value: machine.data.serverId!, stamp }],
  });
}

async function join(app: ProtocolClient, computer: string) {
  const member = holder();
  const key = Buffer.from(member.publicKey).toString("base64");
  const admitted = await app.client.call("hub.admit", { computer, name: "Lamp", key });
  expect(admitted.state).toBe("admitted");
  return member;
}

describe.skipIf(withoutSshd)("the programs of a computer on the hub", { timeout: 90_000 }, () => {
  registerPhoneHooks();

  test("only a few run at once, another computer is not held up, and a place frees itself", async () => {
    const { app } = await startHub();
    await chooseItself(app);
    const [lamp, desk] = [await join(app, lampId), await join(app, deskId)];
    const hold = () => lamp.spawn([], "hub-take");
    let held = Array.from({ length: maxHubPrograms }, hold);
    const holdAll = () => (held = held.map((one) => (one.exitCode === null ? one : hold())));
    await expect
      .poll(
        async () => {
          holdAll();
          return (await lamp.run("hub-take", { input: nothing })).stdout;
        },
        { timeout: 15_000 },
      )
      .toBe(line("busy"));
    expect((await desk.run("hub-take", { input: nothing })).stdout).toBe(line("taken"));

    held[0]!.kill("SIGKILL");
    await expect
      .poll(async () => (await lamp.run("hub-take", { input: nothing })).stdout, {
        timeout: 15_000,
      })
      .toBe(line("taken"));
  });

  test("a line of an earlier version gets the new form when the server starts", async () => {
    const { server, app } = await startHub();
    await chooseItself(app);
    const lamp = await join(app, lampId);
    const now = keys();
    await stop(server);
    const earlier = now.replace(/sh -c '[^']*; exec /, "sh -c 'exec ");
    expect(earlier).not.toBe(now);
    const other = "\n# theirs hub-take\ncommand=\"sh -c 'exec x'\" ssh-ed25519 AAAA them";
    writeFileSync(keysPath, earlier + other);
    chmodSync(keysPath, 0o640);

    await startHub();
    expect(keys()).toBe(`${mine}${other}\n${now.split("\n").at(-1)}`);
    expect(statSync(keysPath).mode & 0o777).toBe(0o640);
    expect((await lamp.run("hub-take", { input: nothing })).stdout).toBe(line("taken"));
  });
});
