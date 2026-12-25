import { mkdtempSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import { Directory } from "../directory.ts";
import { registerPhoneHooks, sshd, withoutSshd } from "../phones/test-phones-sshd.ts";
import { TestSshd } from "../phones/test-sshd.ts";
import { memoryDatabase } from "../test-connection.ts";
import { connect, home, root } from "../test-session-server.ts";
import { TestClock } from "../test-sessions.ts";
import type { ProtocolClient } from "../test-support.ts";
import { Member, retryMs } from "./member.ts";
import { received } from "./test-hub-other.ts";
import { admit, chooseItself, serverId, startHub } from "./test-hub-sshd.ts";

const lampId = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const slow = { timeout: 30_000 };
const at = (port: number) => ({ address: "127.0.0.1", port });

/** A computer that joined over the `away` server, in a test where loopback stands for a network. */
async function joinedAt(app: ProtocolClient, away: TestSshd) {
  const hub = await serverId(app);
  const clock = new TestClock();
  let tries = 0;
  const member = new Member({
    db: memoryDatabase(),
    dataDir: mkdtempSync(join(root, "lamp-")),
    directory: new Directory(),
    clock,
    log: () => {},
    takeOwn: () => {},
    automationName: () => undefined,
    changed: () => tries++,
    network: () => "any",
    leadsElsewhere: () => true,
  });
  member.use(hub, false);
  member.start();
  const { user } = await admit(app, lampId, await member.key(hub));
  const hostKeys = [sshd, away].map(({ hostKey }) => {
    const [type = "", encoded = ""] = hostKey.split(" ");
    return { type, encoded };
  });
  member.join({ hub, user, addresses: [at(away.port)], hostKeys });
  const next = async (from = tries) => {
    clock.advance(Math.max(...retryMs));
    await expect.poll(() => tries, slow).toBeGreaterThan(from);
    return member.link?.state;
  };
  expect(await next()).toBe("reached");
  const notice = { session: "s1", cause: "failed", request: null, at: 1 };
  return {
    member,
    next,
    /** Lets the computer hand over a notice, and gives how that ended. */
    bring(id: string) {
      const from = tries;
      member.made({ ...notice, id } as Parameters<Member["made"]>[0]);
      return next(from);
    },
  };
}

/** Every SSH server of the hub that started keeps its key, so that it can start again as itself. */
const keyFiles = () =>
  readdirSync(root)
    .filter((name) => name.startsWith("sshd-"))
    .map((name) => join(root, name, "host_key"));

describe.skipIf(withoutSshd)("a hub at several addresses", { timeout: 90_000 }, () => {
  registerPhoneHooks();

  test("a computer finds its hub where the hub said, passes by another machine there, and comes back", async () => {
    const servers: TestSshd[] = [];
    const startAt = async (port?: number, keyFile?: string) => {
      const settings = keyFile === undefined ? [] : [`HostKey ${keyFile}`];
      const server = await TestSshd.start(root, home, settings, port);
      servers.push(server);
      return server;
    };
    const [homeKey] = keyFiles();
    const away = await startAt();
    const awayKey = keyFiles().find((one) => one !== homeKey);
    try {
      await startHub();
      const app = await connect();
      await chooseItself(app);
      await app.client.call("hub.follow", {});
      const lamp = await joinedAt(app, away);
      const addresses = () => lamp.member.way!.addresses;
      expect(addresses()).toEqual([at(away.port), at(sshd.port)]);

      away.stop();
      expect(await lamp.bring("n1")).toBe("reached");
      expect(addresses()).toEqual([at(sshd.port), at(away.port)]);

      sshd.stop();
      const stranger = await startAt(sshd.port);
      const awayAgain = await startAt(away.port, awayKey);
      expect(await lamp.bring("n2")).toBe("reached");
      expect(addresses()).toEqual([at(away.port), at(sshd.port)]);

      awayAgain.stop();
      expect(await lamp.bring("n3")).toBe("failed");
      expect(lamp.member.link?.message).toMatch(/another host key/);
      stranger.stop();
      await startAt(sshd.port, homeKey);
      expect(await lamp.next()).toBe("reached");
      expect(received(app).map(({ notice }) => notice.id)).toEqual(["n1", "n2", "n3"]);
    } finally {
      for (const one of servers) one.stop();
    }
  });
});
