import { mkdirSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { root, useSessionServers } from "../test-session-server.ts";
import { pairLineText } from "./key-lines.ts";
import { createSystemSsh, type SshServer } from "./ssh.ts";
import { withoutSshd } from "./test-phones-sshd.ts";
import { publicHalf, TestSshd } from "./test-sshd.ts";

const { signal } = new AbortController();
const id = "a".repeat(32);
const line = pairLineText({
  id,
  instance: "b".repeat(12),
  publicKey: publicHalf(Buffer.alloc(32, 5)),
  command: `sh -c 'exec /bin/echo pair ${id}'`,
  expires: "20300102030405Z",
});

describe.skipIf(withoutSshd)("an SSH server that comes back with another host key", () => {
  useSessionServers();
  let running: TestSshd | undefined;
  afterEach(() => running?.stop());

  test("is seen as it is now when nothing of it is kept", { timeout: 30_000 }, async () => {
    const home = join(root, "phone-home");
    mkdirSync(join(home, ".ssh"), { recursive: true, mode: 0o700 });
    running = await TestSshd.start(root, home);
    const { port, hostKey: before } = running;
    const [own, others] = [createSystemSsh({ unkeptPort: port }), createSystemSsh()];
    const look = async (ssh: typeof own) => {
      const server = (await ssh.find(port, signal)) as SshServer;
      const keys = await ssh.scan(server, signal);
      if (keys === "missing") throw new Error("ssh-keyscan is missing");
      const check = await ssh.accepts(server, keys, userInfo().username, line, signal);
      return { check, keys: keys.map(({ type, encoded }) => `${type} ${encoded}`) };
    };
    for (const ssh of [own, others])
      expect(await look(ssh)).toEqual({ check: "refused", keys: [before] });

    await running.end();
    expect(await own.find(port, signal)).toBeUndefined();
    running = await TestSshd.start(root, home, ["PubkeyAuthentication no"], port);
    expect(running.hostKey).not.toBe(before);
    expect(await look(own)).toEqual({ check: "no-keys", keys: [running.hostKey] });
    expect((await look(others)).keys).toEqual([before]);
  });
});
