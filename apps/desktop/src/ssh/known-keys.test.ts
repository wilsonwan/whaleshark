import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import type { HostKey } from "@whaleshark/protocol";
import { hasFingerprint, knownKeys } from "./known-keys";
import { temporaryFolder } from "./test-support";

let folder: string;
let remove: () => Promise<void>;
let config: string;
let knownHosts: string;
beforeEach(async () => {
  ({ path: folder, remove } = await temporaryFolder());
  config = join(folder, "config");
  knownHosts = join(folder, "known hosts");
  writeFileSync(
    config,
    `GlobalKnownHostsFile none\nUserKnownHostsFile "${join(folder, "missing")}" "${knownHosts}"\n`,
  );
  writeFileSync(knownHosts, "");
});
afterEach(() => remove());

function newKey(name: string): HostKey {
  const file = join(folder, name);
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", file]);
  const [type = "", encoded = ""] = readFileSync(`${file}.pub`, "utf8").split(" ");
  return { type, encoded };
}

const line = (host: string, { type, encoded }: HostKey) => `${host} ${type} ${encoded}\n`;
const known = (host: string, port?: number) =>
  knownKeys({ host, port }, { env: { PATH: process.env.PATH }, extraArgs: ["-F", config] });

test("finds the keys of an address and port, also where the names are hashed", async () => {
  const [one, two] = [newKey("one"), newKey("two")];
  appendFileSync(knownHosts, line("192.0.2.7", one) + line("[192.0.2.7]:2222", two));
  expect(await known("192.0.2.7")).toEqual([one]);
  expect(await known("192.0.2.7", 2222)).toEqual([two]);
  expect(await known("192.0.2.8")).toEqual([]);
  execFileSync("ssh-keygen", ["-q", "-H", "-f", knownHosts], { stdio: "ignore" });
  expect(await known("192.0.2.7", 2222)).toEqual([two]);
});

test("follows the names in the configuration, and leaves out a revoked key", async () => {
  const key = newKey("key");
  appendFileSync(config, "Host kiln\n  HostKeyAlias furnace\n");
  appendFileSync(knownHosts, line("furnace", key) + line("lathe", key));
  expect(await known("kiln", 2222)).toEqual([key]);
  appendFileSync(knownHosts, `@revoked ${line("lathe", key)}`);
  expect(await known("lathe")).toEqual([]);
});

test("tells a fingerprint as ssh shows it", () => {
  const key = newKey("key");
  const other = newKey("other");
  for (const hash of ["sha256", "md5"]) {
    const shown = execFileSync("ssh-keygen", ["-l", "-E", hash, "-f", join(folder, "key.pub")]);
    const fingerprint = shown.toString().split(" ")[1]!;
    expect(hasFingerprint(key, fingerprint)).toBe(true);
    expect(hasFingerprint(other, fingerprint)).toBe(false);
  }
});
