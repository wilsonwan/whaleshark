import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { temporaryFolder } from "../test-support.ts";
import { keyFiles, keyRefused, noSsh, sshCommand } from "./problems.ts";

let root: string;
let remove: () => Promise<void>;

beforeEach(async () => {
  ({ path: root, remove } = await temporaryFolder());
});

afterEach(() => remove());

test.each([
  ["Ubuntu", 'NAME="Ubuntu"\nID=ubuntu\nID_LIKE=debian\n', /apt install.*enable --now ssh$/],
  ["Debian", "ID=debian\n", /apt install.*enable --now ssh$/],
  ["Linux Mint", 'ID=linuxmint\nID_LIKE="ubuntu debian"\n', /apt install/],
  ["Fedora", "ID=fedora\n", /dnf install.*enable --now sshd$/],
])("has the command that turns SSH on for %s", (_name, release, command) => {
  expect(sshCommand(release)).toMatch(command);
  expect(noSsh("studio", undefined, release)).toMatchObject({
    message: expect.stringMatching(/Run this command there/),
    command: expect.stringMatching(command),
  });
});

test("gives no command for a system it does not know, or a port that was asked for", () => {
  expect(noSsh("studio", 22, "ID=arch\n")).toEqual({
    reason: "no-ssh",
    message:
      "No SSH server is running on studio, and the phone connects over SSH. Install and start OpenSSH there, then try again.",
  });
  expect(noSsh("studio", 2222, "ID=ubuntu\n")).toEqual({
    reason: "no-ssh",
    message: "No SSH server answers on port 2222 of studio.",
  });
});

test("finds the file that the SSH server's settings name, and the first one counts", () => {
  expect(keyFiles(join(root, "none"))).toBeUndefined();
  writeFileSync(
    join(root, "sshd_config"),
    "#AuthorizedKeysFile x\nMatch User a\nAuthorizedKeysFile /match\n",
  );
  expect(keyFiles(root)).toBeUndefined();
  writeFileSync(join(root, "sshd_config"), "authorizedkeysfile .ssh/authorized_keys /etc/%u\n");
  expect(keyFiles(root)).toEqual([".ssh/authorized_keys", "/etc/%u"]);
  mkdirSync(join(root, "sshd_config.d"));
  writeFileSync(join(root, "sshd_config.d/10-keys.conf"), 'AuthorizedKeysFile="/etc/keys/%u"\n');
  expect(keyFiles(root)).toEqual(["/etc/keys/%u"]);
});

test("explains why the SSH server did not take the key", () => {
  const why = (paths?: string[]) => keyRefused("studio", "sam", root, paths ?? []);
  chmodSync(root, 0o755);
  expect(why(["/etc/keys/%u"]).message).toMatch(/reads? keys from \/etc\/keys\/%u, not from/);
  expect(why([".ssh/authorized_keys"]).message).toMatch(/did not take the key/);
  expect(why(["%h/.ssh/authorized_keys"]).message).toMatch(/did not take the key/);
  expect(why([`${root}/.ssh/authorized_keys`]).message).toMatch(/did not take the key/);
  chmodSync(root, 0o775);
  expect(why([".ssh/authorized_keys"])).toMatchObject({
    message: expect.stringMatching(/Other users can write/),
    command: "chmod go-w ~",
  });
});
