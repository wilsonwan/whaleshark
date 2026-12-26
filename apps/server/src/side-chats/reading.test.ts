import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { failure, useHarness } from "../files-test-support.ts";
import { commitAll, git, initRepository } from "../git-test-support.ts";
import { gitRunner } from "../git-run.ts";
import { GitReader } from "../git.ts";
import { GitTargets } from "../git-target.ts";
import { memoryDatabase } from "../test-connection.ts";
import { isKeyFile } from "./key-files.ts";
import { maxReadingBytes, Reading } from "./reading.ts";

const harness = useHarness();
const signal = new AbortController().signal;

function setup(folder = "") {
  const h = harness();
  h.folders.set("s", join(h.project, folder));
  const targets = new GitTargets({ db: memoryDatabase(), projects: { get: () => undefined } });
  const own: Pick<GitTargets, "folder" | "repository" | "discover"> = {
    folder: async () => join(h.project, folder),
    repository: (run, path) => targets.repository(run, path),
    discover: (run, path) => targets.discover(run, path),
  };
  const gitReader = new GitReader({
    runGit: gitRunner({ environment: async () => h.env, clock: h.clock }),
    clock: h.clock,
    targets: own as GitTargets,
    log: () => {},
  });
  return { h, reading: new Reading({ files: h.files, git: gitReader }) };
}

test("reads a file line by line and says where to read on", async () => {
  const { h, reading } = setup();
  h.write("a.txt", "one\r\ntwo\nthree\n");
  expect(await reading.read("s", "a.txt", 1)).toBe("one\ntwo\nthree");
  expect(await reading.read("s", "./a.txt", 3)).toBe("three");
  expect(await reading.read("s", "a.txt", 9)).toBe("[The file has 3 lines.]");
  h.write("long.txt", Array.from({ length: 9000 }, (_, n) => `line ${n + 1}`).join("\n"));
  const first = await reading.read("s", "long.txt", 1);
  expect(Buffer.byteLength(first)).toBeLessThan(maxReadingBytes + 200);
  const next = Number(/Read on from line (\d+)/.exec(first)![1]);
  expect((await reading.read("s", "long.txt", next)).split("\n")[0]).toBe(`line ${next}`);
});

test.each(["../other/a.txt", "/etc/hostname", "sub/../../x", ".git/config"])(
  "refuses %s, which is outside the folder",
  async (path) => {
    const { h, reading } = setup();
    initRepository(h.env, h.project);
    await failure(reading.read("s", path, 1));
    await failure(reading.list("s", path));
    await failure(reading.changes("s", path));
    await failure(reading.search("s", "x", false, path, signal));
  },
);

test("refuses a link that leads out of the folder", async () => {
  const { h, reading } = setup("inner");
  h.write("outer.txt", "outer words");
  h.write("inner/a.txt", "a");
  symlinkSync(join(h.project, "outer.txt"), join(h.project, "inner/link.txt"));
  expect((await failure(reading.read("s", "link.txt", 1))).code).toBe("outside_folder");
});

test("leaves files that hold keys alone, by name, through a link and by content", async () => {
  const { h, reading } = setup();
  const secret = "hunter2secret";
  initRepository(h.env, h.project);
  h.write("app.ts", `const other = "${secret}-not";\n`);
  commitAll(h.env, h.project);
  h.write(".env", `KEY=${secret}\n`);
  h.write("notes", `-----BEGIN OPENSSH PRIVATE KEY-----\n${secret}\n`);
  symlinkSync(".env", join(h.project, "settings.txt"));
  for (const path of [".env", "settings.txt", "notes"]) {
    expect((await failure(reading.read("s", path, 1))).code).toBe("permission_denied");
    expect((await failure(reading.changes("s", path))).code).toBe("permission_denied");
  }
  const found = await reading.search("s", secret, false, "", signal);
  expect(found).toBe(`app.ts:1: const other = "${secret}-not";`);
});

test("shows only the changes inside the session's folder", async () => {
  const { h, reading } = setup("inner");
  initRepository(h.env, h.project);
  h.write("outer.txt", "1\n");
  h.write("inner/a.txt", "one\ntwo\n");
  commitAll(h.env, h.project);
  h.write("outer.txt", "2\n");
  h.write("inner/a.txt", "one\n2\n");
  h.write("inner/new.txt", "new\n");
  const all = await reading.changes("s", "");
  expect(all).toContain("a.txt: modified, not staged");
  expect(all).toContain("new.txt: untracked");
  expect(all).not.toContain("outer");
  expect(await reading.changes("s", "a.txt")).toBe("Not staged:\n@@ -1 +1 @@\n one\n-two\n+2");
  git(h.env, h.project, "add", "-A");
  expect(await reading.changes("s", "a.txt")).toContain("Staged:");
});

test("finds and lists files", async () => {
  const { h, reading } = setup();
  h.write("src/app.ts");
  h.write("readme.md");
  expect(await reading.find("s", "app")).toBe("src/app.ts");
  expect(await reading.list("s", "")).toBe("src/\nreadme.md");
  expect(await reading.list("s", "src")).toBe("app.ts");
  expect(await reading.changes("s", "")).toBe("The folder is not in a Git repository.");
});

test("knows key files by name", () => {
  const keys = [".env", "a/.env.local", "prod.env", "x/server.pem", "id_ed25519", ".ssh/config"];
  const more = [".npmrc", "credentials.json", "secrets.yaml", ".docker/config.json", "A.KEY"];
  const copies = ["id_rsa_work", "id_ed25519.bak", ".env.example.local"];
  const plain = [
    ".env.example",
    ".env.dist",
    "id_ed25519.pub",
    "src/secrets.ts",
    "environment.ts",
    "key.ts",
  ];
  expect([...keys, ...more, ...copies].filter((path) => !isKeyFile(path))).toEqual([]);
  expect(plain.filter(isKeyFile)).toEqual([]);
});
