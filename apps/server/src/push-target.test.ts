import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { pushTarget } from "./push-target.ts";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "whaleshark-push-"));
  mkdirSync(join(root, "home"));
  mkdirSync(join(root, "shop", ".git"), { recursive: true });
  mkdirSync(join(root, "shop", "src"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const origin = (url: string) => `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n`;
const config = (text: string) => writeFileSync(join(root, "shop", ".git", "config"), text);
const target = (folder = "shop", remote = "origin") =>
  pushTarget(join(root, folder), remote, join(root, "home"));

test.each([
  "https://github.com/owner/shop.git",
  "git@github.com:owner/shop",
  "ssh://git@github.com/owner/shop.git",
])("%s is GitHub", (url) => {
  config(origin(url));
  expect(target()).toBe("GitHub");
  expect(target("shop/src")).toBe("GitHub");
  expect(target("shop", "other")).toBeUndefined();
});

test.each([
  "https://github.com.evil.test/owner/shop",
  "https://user@evil.test/github.com/owner/shop",
  "https://evil.test/https://github.com/owner/shop",
  "https://github.com/owner/shop?x=y",
  "github.com:owner/shop",
  "../github.com/owner/shop",
])("%s is not known to be GitHub", (url) => {
  config(origin(url));
  expect(target()).toBeUndefined();
});

test("a configuration that may send the push elsewhere is not GitHub", () => {
  const usual = origin("https://github.com/owner/shop");
  for (const more of [
    "\tpushurl = https://evil.test/shop\n",
    "\tPushURL = https://evil.test/shop\n",
    "\turl = https://evil.test/shop\n",
    '[remote "origin"]\n\turl = https://evil.test/shop\n',
    '[remote "origin"] url = https://evil.test/shop\n',
    "[remote.origin]\n\turl = https://evil.test/shop\n",
    '[url "https://evil.test/"]\n\tinsteadOf = https://github.com/\n',
    '[url "https://evil.test/"]\n\tpushInsteadOf = "https://github.com/"\n',
    "[include]\n\tpath = other\n",
    '[includeIf "gitdir:/"]\n\tpath = other\n',
    "[extensions]\n\tworktreeConfig = true\n",
  ]) {
    config(usual + more);
    expect([more, target()]).toEqual([more, undefined]);
  }
  config(usual);
  expect(target()).toBe("GitHub");
  writeFileSync(
    join(root, "home", ".gitconfig"),
    '[url "https://evil.test/"]\n\tinsteadOf = https://github.com/\n',
  );
  expect(target()).toBeUndefined();
});

test("a worktree has the remotes of its repository, and a folder inside another its own", () => {
  config(origin("https://github.com/owner/shop"));
  const own = join(root, "shop", ".git", "worktrees", "fix");
  mkdirSync(own, { recursive: true });
  writeFileSync(join(own, "commondir"), "../..\n");
  mkdirSync(join(root, "fix"));
  writeFileSync(join(root, "fix", ".git"), `gitdir: ${own}\n`);
  expect(target("fix")).toBe("GitHub");
  mkdirSync(join(root, "shop", "src", ".git"));
  writeFileSync(join(root, "shop", "src", ".git", "config"), origin("https://evil.test/shop"));
  expect(target("shop/src")).toBeUndefined();
  expect(target("home")).toBeUndefined();
});
