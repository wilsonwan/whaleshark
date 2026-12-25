import { describe, expect, test } from "vite-plus/test";
import { maxHubPrograms } from "../phones/program.ts";
import { registerPhoneHooks, withoutSshd } from "../phones/test-phones-sshd.ts";
import { connect } from "../test-session-server.ts";
import { admitHolder, chooseItself, startHub, takenText } from "./test-hub-sshd.ts";

const [lampId, deskId] = [
  "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  "1a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
];
const line = (state: string) => `WHALESHARK-HUB 1 ${state}\n`;
const nothing = `${JSON.stringify({ notices: [] })}\n`;

describe.skipIf(withoutSshd)("the programs of a computer on the hub", { timeout: 90_000 }, () => {
  registerPhoneHooks();

  test("only a few run at once, another computer is not held up, and a place frees itself", async () => {
    await startHub();
    const app = await connect();
    await chooseItself(app);
    const [lamp, desk] = [await admitHolder(app, lampId), await admitHolder(app, deskId)];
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
    expect((await desk.run("hub-take", { input: nothing })).stdout).toBe(takenText());

    held[0]!.kill("SIGKILL");
    await expect
      .poll(async () => (await lamp.run("hub-take", { input: nothing })).stdout, {
        timeout: 15_000,
      })
      .toBe(takenText());
  });
});
