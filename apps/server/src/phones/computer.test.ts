import { appendFileSync, chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import { connect, home, root, start } from "../test-session-server.ts";
import { encodedKey, phoneLineText } from "./key-lines.ts";
import { systemSsh } from "./ssh.ts";
import { attachCommand, TestSshd } from "./test-sshd.ts";
import {
  holder,
  keys,
  keysPath,
  mine,
  sshd,
  registerPhoneHooks,
  withoutSshd,
} from "./test-phones-sshd.ts";

describe.skipIf(withoutSshd)("what a real SSH server allows", { timeout: 60_000 }, () => {
  registerPhoneHooks();

  test("a phone runs commands as with a plain key, without a server program", async () => {
    const [plain, phone] = [holder(), holder()];
    appendFileSync(
      keysPath,
      `\nssh-ed25519 ${encodedKey(plain.publicKey)} plain\n${phoneLineText("c".repeat(32), phone.publicKey)}\n`,
    );
    const input = Buffer.from(Array.from({ length: 100_000 }, (_, i) => i % 256));
    const commands: [string, (string | Buffer)?][] = [
      ["cat", input],
      ["sh -s", `printf '%s|' "a  b" 'c"d' "$HOME" \\\\; exit 7\n`],
      [`printf '%s|' "a  b" 'c"d' \\$x '*' "$((1+2))"; echo err >&2; exit 3`],
      [`sh -c 'p="\${XDG_DATA_HOME:-}"; case "$p" in /*) ;; *) p="$HOME/x";; esac; echo "$p"'`],
      ["kill -TERM $$"],
      ["no-such-command-here"],
      ["true"],
      [attachCommand],
      ["echo one\necho two"],
      [`echo '${"long ".repeat(4000)}'`],
    ];
    await Promise.all(
      commands.map(async ([command, stdin = ""]) => {
        const [expected, actual] = await Promise.all(
          [plain, phone].map((key) => key.run(command, { input: stdin })),
        );
        // The name that bash gives itself in its errors differs, as a login names it "bash".
        const own = /^\S*\/(?=\w+: line )/gm;
        expect({ ...actual, stderr: actual.stderr.replace(own, "") }).toEqual(expected);
      }),
    );
    expect((await phone.run("echo $WHALESHARK_PHONE")).stdout).toBe(`${"c".repeat(32)}\n`);
    expect((await phone.run("echo x", { args: ["-tt"] })).stderr).toMatch(/PTY allocation/);
    const forward = ["-R", "0:127.0.0.1:1", "-o", "ExitOnForwardFailure=yes"];
    expect((await phone.run("true", { args: forward })).stderr).toMatch(/forwarding failed/);
  });

  test("a phone runs nothing once its own line is not in the file, or the file cannot be read", async () => {
    const phone = holder();
    const line = phoneLineText("c".repeat(32), phone.publicKey);
    writeFileSync(keysPath, line);
    const args = await phone.open(join(root, "open.sock"));
    const code = async () => (await phone.run("exit 3", { args })).code;
    expect(await code()).toBe(3);
    for (const text of [`# ${line}`, `${line} old`, line.replace(/c{32}$/, "d".repeat(32)), ""]) {
      writeFileSync(keysPath, text);
      expect(await code()).toBe(77);
    }
    writeFileSync(keysPath, Buffer.concat([Buffer.from([0xff, 0, 0x0a]), Buffer.from(line)]));
    expect(await code()).toBe(3);
    if (process.getuid?.() !== 0) {
      chmodSync(keysPath, 0);
      expect(await code()).toBe(77);
    }
    rmSync(keysPath);
    expect(await code()).toBe(77);
  });

  test.each([
    ["takes no keys", ["PubkeyAuthentication no", "PasswordAuthentication yes"], "keys-off"],
    ["reads another file", ["AuthorizedKeysFile /nowhere/keys"], "key-refused"],
    ["does not let this user in", ["DenyUsers *"], "key-refused"],
  ])("says so when the SSH server %s", async (_name, settings, reason) => {
    const other = await TestSshd.start(root, home, settings);
    try {
      await start("phones");
      const app = await connect();
      const made = await app.client.call("phones.pair", { port: other.port });
      expect(made).toMatchObject({ state: "unavailable", reason });
      expect(keys()).toBe(mine);
    } finally {
      other.stop();
    }
  });

  test("says so when the SSH server turns this computer away for a while", async () => {
    const other = await TestSshd.start(root, home, ["PerSourcePenalties noauth:60 min:1"]).catch(
      () => undefined,
    );
    // OpenSSH has these penalties from version 9.8.
    if (!other) return;
    try {
      await start("phones");
      const app = await connect();
      await systemSsh.find(other.port, new AbortController().signal);
      const made = await app.client.call("phones.pair", { port: other.port });
      expect(made).toMatchObject({ state: "unavailable", reason: "blocked" });
      expect(keys()).toBe(mine);
    } finally {
      other.stop();
    }
  });

  test("says so when no SSH server answers", async () => {
    sshd.stop();
    await start("phones");
    const app = await connect();
    const made = await app.client.call("phones.pair", { port: sshd.port });
    expect(made).toMatchObject({ state: "unavailable", reason: "no-ssh" });
  });

  test("the production server does not use a home folder that is not the account's", async () => {
    await start("production");
    const app = await connect();
    expect(await app.client.call("phones.pair", {})).toMatchObject({ reason: "home" });
    expect(keys()).toBe(mine);
  });
});
