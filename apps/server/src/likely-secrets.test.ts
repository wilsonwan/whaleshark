import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { write } from "./git-test-support.ts";
import { likelySecrets } from "./likely-secrets.ts";

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ws-")));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("a file that begins with a private key counts, whatever its name", async () => {
  const key = (kind: string) => `-----BEGIN ${kind}-----\nmade up\n`;
  write(root, "openssh", key("OPENSSH PRIVATE KEY"));
  write(root, "plain", key("PRIVATE KEY"));
  write(root, "bytes", "\uFEFF\n" + key("RSA PRIVATE KEY"));
  write(root, "pgp.asc", key("PGP PRIVATE KEY BLOCK"));
  write(root, "putty", "PuTTY-User-Key-File-3: ssh-ed25519\n");
  write(root, "public", key("PUBLIC KEY"));
  write(root, "docs.md", "A key starts so:\n" + key("PRIVATE KEY"));
  write(root, "empty", "");
  const paths = ["openssh", "plain", "bytes", "pgp.asc", "putty", "public", "docs.md", "empty"];
  const found = await likelySecrets(
    root,
    [...paths, "gone"].map((path) => Buffer.from(path)),
  );
  expect(found.map(String)).toEqual(paths.slice(0, 5));
});

test("a link, a folder and a named pipe are not opened, and a name of any bytes is looked at", async () => {
  write(root, "elsewhere", "-----BEGIN PRIVATE KEY-----\n");
  symlinkSync("elsewhere", join(root, "link"));
  mkdirSync(join(root, "folder"));
  execFileSync("mkfifo", [join(root, "pipe")]);
  const odd = Buffer.concat([Buffer.from([0xff]), Buffer.from(".pem")]);
  const paths = [...["link", "folder", "pipe"].map((path) => Buffer.from(path)), odd];
  expect(await likelySecrets(root, paths)).toEqual([odd]);
});
