import { existsSync, writeFileSync } from "node:fs";
import { connect as connectSocket } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import { connect, dataDir, home, root, start } from "../test-session-server.ts";
import { instanceOf, pairLineText } from "./key-lines.ts";
import { systemSsh } from "./ssh.ts";
import { publicHalf, TestSshd } from "./test-sshd.ts";
import {
  change,
  holder,
  keys,
  keysPath,
  makeCode,
  scan,
  sshd,
  registerPhoneHooks,
  withoutSshd,
} from "./test-phones-sshd.ts";

describe.skipIf(withoutSshd)("a one-time key over a real SSH server", { timeout: 60_000 }, () => {
  registerPhoneHooks();

  test("two phones with one code: one asks, and the other is not let near", async () => {
    await start("phones");
    const app = await connect();
    const code = await makeCode(app);
    const [first, second] = [scan(code), scan(code)];
    const asks = [first, second].map((one) => one.ask(holder().publicKey, "Pixel"));
    await change(app, "asked");
    const statuses = () => asks.map((ask) => ask.statuses.at(-1) ?? "");
    await expect
      .poll(() => statuses().filter((status) => status.endsWith("waiting")).length, {
        timeout: 15_000,
      })
      .toBe(1);
    const other = statuses()[0]!.endsWith("waiting") ? asks[1]! : asks[0]!;
    await other.ended;
    expect(["", "WHALESHARK-PAIR 1 used"]).toContain(other.statuses.at(-1) ?? "");
    expect((await scan(code).run("pair")).stderr).toMatch(/Permission denied/);
    expect(app.events.filter(({ name }) => name === "phones.pairing")).toHaveLength(1);
  });

  test("SSH itself refuses a one-time key after its end", async () => {
    const server = { host: "127.0.0.1", port: sshd.port, software: "OpenSSH_9.1" };
    for (const software of ["OpenSSH_9.1", "OpenSSH_8.2"])
      for (const [offset, taken] of [
        [-2000, false],
        [60_000, true],
      ] as const) {
        const seed = Buffer.alloc(32, 5);
        const id = "a".repeat(32);
        const expires = await systemSsh.expiry({ ...server, software }, Date.now() + offset);
        const line = pairLineText({
          id,
          instance: instanceOf(dataDir),
          publicKey: publicHalf(seed),
          command: `sh -c 'exec /bin/echo pair ${id}'`,
          expires,
        });
        writeFileSync(keysPath, `${line}\n`);
        const { stdout, stderr } = await holder(seed).run("pair");
        if (taken) expect(stdout).toBe(`pair ${id}\n`);
        else expect(stderr).toMatch(/Permission denied/);
      }
  });

  test("the one-time key can do nothing except ask", async () => {
    await start("phones");
    const code = await makeCode(await connect());
    const once = scan(code);
    const made = join(home, "made");
    const invalid = "WHALESHARK-PAIR 1 invalid\n";
    const local = join(root, "local");
    writeFileSync(local, "data");
    const remote = `${userInfo().username}@127.0.0.1`;
    const port = String(sshd.port);

    const [command, script, shell, terminal, copy, oldCopy, files] = await Promise.all([
      once.run(`touch ${made}; echo ran`),
      once.run("sh -s", { input: `touch ${made}; echo ran\n` }),
      once.run(undefined, { input: `touch ${made}\necho ran\n` }),
      once.run(undefined, { args: ["-tt"], input: `touch ${made}\necho ran\n` }),
      once.run(undefined, {
        program: "scp",
        args: ["-P", port, local, `${remote}:${made}`],
      }),
      once.run(`scp -t ${made}`, { input: "C0644 4 made\ndata\0" }),
      once.run(undefined, {
        program: "sftp",
        args: ["-P", port, remote],
        input: `put ${local} ${made}\n`,
      }),
    ]);
    for (const { stdout } of [command, script, shell, oldCopy]) expect(stdout).toBe(invalid);
    expect(terminal.stderr).toMatch(/PTY allocation request failed/);
    expect(terminal.stdout).not.toContain("ran");
    for (const { code: exit } of [copy, files]) expect(exit).not.toBe(0);
    expect(existsSync(made)).toBe(false);

    const agent = await once.run("env", { args: ["-A", "-X", "-v"] });
    expect(agent.stdout).toBe(invalid);
    expect(
      (await once.run("x", { args: ["-R", "0:127.0.0.1:1", "-o", "ExitOnForwardFailure=yes"] }))
        .stderr,
    ).toMatch(/remote port forwarding failed/);
    expect((await once.run(undefined, { args: ["-W", `127.0.0.1:${port}`] })).stderr).toMatch(
      /administratively prohibited|open failed/,
    );
    const socket = join(root, "forwarded");
    const child = once.spawn(["-L", `${socket}:${join(dataDir, "server.sock")}`, "-N"]);
    await expect.poll(() => existsSync(socket), { timeout: 10_000 }).toBe(true);
    const received = await new Promise<number>((resolve) => {
      let bytes = 0;
      const client = connectSocket(socket);
      client.on("data", (chunk: Buffer) => (bytes += chunk.length));
      client.on("error", () => {});
      client.on("close", () => resolve(bytes));
    });
    expect(received).toBe(0);
    child.kill("SIGKILL");
    expect(keys()).toContain("whaleshark-pair");
  });

  test("a wrong host key ends the pairing before the phone sends anything", async () => {
    await start("phones");
    const app = await connect();
    const { text } = await makeCode(app);
    const other = await TestSshd.start(root, home);
    try {
      const seed = Buffer.from(/^once (\S+)$/m.exec(text)![1]!, "base64");
      const once = holder(seed, { port: sshd.port, hostKey: other.hostKey });
      expect((await once.run("pair")).stderr).toMatch(/Host key verification failed/);
      expect(text).toContain(sshd.hostKey);
      expect(app.events.filter(({ name }) => name === "phones.pairing")).toEqual([]);
    } finally {
      other.stop();
    }
  });

  test("a phone that does not send one key and one name asks nobody", async () => {
    await start("phones");
    const app = await connect();
    const once = scan(await makeCode(app));
    const inputs = [
      "hello\n",
      `${JSON.stringify({ key: "AAAA", name: "x" })}\n`,
      `${JSON.stringify({ key: `command="sh" ssh-rsa AAAA\nssh-rsa BBBB`, name: "x" })}\n`,
      `{${"x".repeat(100_000)}\n`,
      `${JSON.stringify({ key: "A", name: "x", id: "y" })}\n`,
      "",
    ];
    const answers = await Promise.all(inputs.map((input) => once.run("pair", { input })));
    for (const { stdout } of answers) expect(stdout).toBe("WHALESHARK-PAIR 1 invalid\n");
    expect(app.events.filter(({ name }) => name === "phones.pairing")).toEqual([]);
    expect(keys()).not.toMatch(/BBBB|"sh" /);
  });
});
