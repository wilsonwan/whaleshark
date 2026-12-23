import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { OwnSshFiles } from "./own-files";
import { temporaryFolder } from "./test-support";

let folder: string;
let remove: () => Promise<void>;
beforeEach(async () => {
  ({ path: folder, remove } = await temporaryFolder());
});
afterEach(() => remove());

const own = (name: string) => join(folder, "ssh", name);

test.skipIf(process.platform === "win32")(
  "makes one key that OpenSSH reads, for this user only, and keeps it",
  () => {
    const key = new OwnSshFiles(folder).publicKey();
    expect(new OwnSshFiles(folder).publicKey()).toBe(key);
    const read = execFileSync("ssh-keygen", ["-y", "-f", own("id_ed25519")], { encoding: "utf8" });
    const blob = Buffer.from(read.split(" ")[1]!, "base64");
    expect(blob.subarray(-32).toString("base64")).toBe(key);
    expect(statSync(join(folder, "ssh")).mode & 0o777).toBe(0o700);
    expect(statSync(own("id_ed25519")).mode & 0o777).toBe(0o600);
  },
);

test("makes a new pair when half of it is gone", () => {
  const files = new OwnSshFiles(folder);
  const before = files.publicKey();
  rmSync(own("id_ed25519"));
  expect(files.publicKey()).not.toBe(before);
});

test("writes the host keys of a connection under its own name, and takes them away", () => {
  const files = new OwnSshFiles(folder);
  const hostKeys = [
    { type: "ssh-ed25519", encoded: "AAAA" },
    { type: "ecdsa-sha2-nistp256", encoded: "BBBB" },
  ];
  expect(files.trust({ id: "0123456789ab", hostKeys })).toEqual({
    knownHosts: own("known-0123456789ab"),
    alias: "whaleshark-0123456789ab",
  });
  expect(files.trust({ id: "0123456789ab", hostKeys, ownKey: true }).identity).toBe(
    own("id_ed25519"),
  );
  expect(readFileSync(own("known-0123456789ab"), "utf8")).toBe(
    "whaleshark-0123456789ab ssh-ed25519 AAAA\nwhaleshark-0123456789ab ecdsa-sha2-nistp256 BBBB\n",
  );
  files.forget("0123456789ab");
  expect(readdirSync(join(folder, "ssh"))).toEqual([]);
});
