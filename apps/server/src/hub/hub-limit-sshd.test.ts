import { chmodSync, statSync, writeFileSync } from "node:fs";
import { describe, expect, test } from "vite-plus/test";
import {
  keys,
  keysPath,
  mine,
  registerPhoneHooks,
  withoutSshd,
} from "../phones/test-phones-sshd.ts";
import { connect, stop } from "../test-session-server.ts";
import { admitHolder, chooseItself, startHub } from "./test-hub-sshd.ts";

const lampId = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const line = (state: string) => `WHALESHARK-HUB 1 ${state}\n`;
const nothing = `${JSON.stringify({ notices: [] })}\n`;

describe.skipIf(withoutSshd)("the programs of a computer on the hub", { timeout: 90_000 }, () => {
  registerPhoneHooks();

  test("a line of an earlier version gets the new form when the server starts", async () => {
    const server = await startHub();
    const app = await connect();
    await chooseItself(app);
    const lamp = await admitHolder(app, lampId);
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
