import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import {
  commitAll,
  initRepository,
  testGitEnvironment,
} from "../apps/server/src/git-test-support.ts";
import { commitOf, hasFile, UnknownVersion, writeCommit, writeCurrent } from "./speed-versions.ts";

test("puts a commit and the checkout as it is now into folders of their own", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "ws-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const git = testGitEnvironment(root);
  const checkout = join(root, "checkout");
  const write = (name: string, text: string) => writeFileSync(join(checkout, name), text);
  mkdirSync(join(checkout, "src"), { recursive: true });
  initRepository(git, checkout);
  write(".gitignore", "built\n");
  write("src/one.ts", "before");
  write("gone.ts", "gone");
  commitAll(git, checkout, "Start");
  const commit = commitOf(checkout, "HEAD");
  write("src/one.ts", "now");
  write("new.ts", "new");
  write("built", "built");
  rmSync(join(checkout, "gone.ts"));

  const [before, now] = [join(root, "before"), join(root, "now")];
  writeCommit(checkout, commit, before);
  writeCurrent(checkout, now);
  expect(readFileSync(join(before, "src/one.ts"), "utf8")).toBe("before");
  expect(existsSync(join(before, "gone.ts"))).toBe(true);
  expect(readFileSync(join(now, "src/one.ts"), "utf8")).toBe("now");
  expect(["new.ts", "gone.ts", "built"].map((name) => existsSync(join(now, name)))).toEqual([
    true,
    false,
    false,
  ]);
  expect(existsSync(`${before}.tar`)).toBe(false);
  expect(["src/one.ts", "new.ts", "src"].map((path) => hasFile(checkout, commit, path))).toEqual([
    true,
    false,
    true,
  ]);
  for (const unknown of ["no-such-branch", "--all"])
    expect(() => commitOf(checkout, unknown)).toThrow(UnknownVersion);
});
