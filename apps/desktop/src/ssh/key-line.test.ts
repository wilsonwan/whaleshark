import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import type { MachineEntry } from "./entry";
import { keyLine, letInCommand, publicKeyLine } from "./key-line";
import { temporaryFolder } from "./test-support";

let home: string;
let remove: () => Promise<void>;
beforeEach(async () => {
  ({ path: home, remove } = await temporaryFolder());
});
afterEach(() => remove());

const entry: MachineEntry = {
  id: "0123456789ab",
  name: "kiln",
  host: "kiln.example",
  connectAtStart: false,
};

function newKey(name: string, comment = "ada@desk"): string {
  const file = join(home, name);
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", comment, "-f", file]);
  return readFileSync(`${file}.pub`, "utf8").trim();
}

const offered = (change: Partial<MachineEntry> = {}) => {
  const config = join(home, "config");
  writeFileSync(config, "IdentityFile ~/missing\nIdentityFile ~/first\nIdentityFile ~/second\n");
  return keyLine(
    { ...entry, ...change },
    { env: { PATH: process.env.PATH }, extraArgs: ["-F", config] },
    home,
  );
};

test("takes the first key that ssh would offer, and the one of the connection before it", async () => {
  expect(await offered()).toBeUndefined();
  const second = newKey("second");
  expect(await offered()).toBe(second);
  const first = newKey("first");
  expect(await offered()).toBe(first);
  expect(await offered({ identityFile: "~/second" })).toBe(second);
});

test("reads nothing but a public key, and keeps its comment out of the shell", () => {
  const key = newKey("key", "ada's $(touch x)\\ desk");
  const [type, encoded] = key.split(" ");
  expect(publicKeyLine(key)).toBe(`${type} ${encoded} ada-s-touch-x-desk`);
  expect(publicKeyLine(`${type} ${encoded}`)).toBe(`${type} ${encoded}`);
  for (const text of [
    "",
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    `ssh-rsa ${encoded}`,
    `${type} AAAA`,
    `${type} ${encoded}'; reboot`,
    `command="reboot" ${key}`,
    `${key}\n${key}`,
  ])
    expect(publicKeyLine(text)).toBeUndefined();
});

test("the command adds the key to the end and leaves what was there", () => {
  const run = (line: string) =>
    execFileSync("sh", ["-c", letInCommand(line)], { env: { PATH: process.env.PATH, HOME: home } });
  const keys = join(home, ".ssh/authorized_keys");
  const line = newKey("key");
  run(line);
  expect(readFileSync(keys, "utf8").trim()).toBe(line);
  expect(statSync(join(home, ".ssh")).mode & 0o777).toBe(0o700);
  expect(statSync(keys).mode & 0o777).toBe(0o600);
  mkdirSync(join(home, "other/.ssh"), { recursive: true });
  home = join(home, "other");
  writeFileSync(join(home, ".ssh/authorized_keys"), "ssh-ed25519 AAAA no-line-end");
  run(line);
  const after = readFileSync(join(home, ".ssh/authorized_keys"), "utf8");
  expect(after.split("\n").filter(Boolean)).toEqual(["ssh-ed25519 AAAA no-line-end", line]);
});
