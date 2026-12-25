import { once } from "node:events";
import { connect as connectTo } from "node:net";
import { describe, expect, test } from "vite-plus/test";
import {
  holder,
  makeCode,
  registerPhoneHooks,
  sshd,
  withoutSshd,
} from "../phones/test-phones-sshd.ts";
import { withoutPenalties } from "../phones/test-sshd.ts";
import { connect } from "../test-session-server.ts";
import { chooseItself, startHub } from "./test-hub-sshd.ts";

const nothing = `${JSON.stringify({ notices: [] })}\n`;
const idOf = (index: number) => `${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`;
const newComputer = (index: number) => {
  const member = holder();
  const key = Buffer.from(member.publicKey).toString("base64");
  return { member, params: { computer: idOf(index), name: `Computer ${index}`, key } };
};

const skips = withoutSshd || withoutPenalties();

describe.skipIf(skips)("an SSH server with its default penalties", { timeout: 90_000 }, () => {
  registerPhoneHooks("yes");

  test("20 computers join at once, and each can hand over its notices", async () => {
    await startHub();
    const app = await connect();
    await chooseItself(app);
    const computers = Array.from({ length: 20 }, (_, index) => newComputer(index));
    const admitted = await Promise.all(
      computers.map(({ params }) => app.client.call("hub.admit", params)),
    );
    expect(admitted.map(({ state }) => state)).toEqual(computers.map(() => "admitted"));
    const taken = await Promise.all(
      computers.map(({ member }) => member.run("hub-take", { input: nothing })),
    );
    expect(taken.map(({ stdout }) => stdout)).toEqual(
      computers.map(() => "WHALESHARK-HUB 1 taken\n"),
    );
  });

  test("a code for a phone can be asked for again and again, also by a hub", async () => {
    await startHub();
    const app = await connect();
    await chooseItself(app);
    const { params } = newComputer(1);
    expect(await app.client.call("hub.admit", params)).toMatchObject({ state: "admitted" });
    for (let count = 0; count < 6; count++) {
      const { pairing } = await makeCode(app);
      await app.client.call("phones.cancel", { pairing });
    }
  });
});

describe.skipIf(skips)("an SSH server that takes no connections", { timeout: 90_000 }, () => {
  registerPhoneHooks("noauth:1 authfail:1 min:8");

  test("a computer is told to wait, leaves no line, and joins later", async () => {
    await startHub();
    const app = await connect();
    await chooseItself(app);
    for (let count = 0; count < 10; count++) {
      const socket = connectTo(sshd.port, "127.0.0.1");
      await once(socket, "data");
      socket.destroy();
    }
    const { params } = newComputer(1);
    const refused = await app.client.call("hub.admit", params);
    expect(refused).toMatchObject({ state: "failed", waitMs: 15_000 });
    expect((await app.client.call("hub.subscribe", {})).members).toEqual([]);
    await expect
      .poll(async () => (await app.client.call("hub.admit", params)).state, {
        timeout: 30_000,
        interval: 1000,
      })
      .toBe("admitted");
  });
});
