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
  pushTarget(join(root, folder), remote, computer());
const computer = (env: Record<string, string> = {}) => ({
  home: join(root, "home"),
  env,
  system: [join(root, "etc", "gitconfig")],
});
const gitHub = "https://github.com/owner/shop";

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
])("%s is not known to be GitHub", (url) => {
  config(origin(url));
  expect(target()).toBe("origin");
});

const elsewhere = [
  "[include]\n\tpath = other\n",
  '[includeIf "gitdir:/"]\n\tpath = other\n',
  "[core][include]\n\tpath = other\n",
  '[remote "origin"]\n\turl = https://evil.test/shop\n',
  '[remote "origin"]\n\tpushurl = https://evil.test/shop\n',
  '[remote "origin"]\n\tpush = refs/heads/main:refs/heads/live\n',
  '[remote "origin"] mirror = true\n',
  "[remote.origin]\n\turl = https://evil.test/shop\n",
  '[core][remote "origin"]\n\tmirror\n',
  '[url "https://evil.test/"]\n\tinsteadOf = https://github.com/\n',
  '[url "https://evil.test/"]\n\tpushInsteadOf = "https://github.com/"\n',
  '[url "https://evil.test/"]\n\tinsteadOf = "https:\\u002f/github.com/"\n',
  '[url "https://evil.test/"]\n\tinsteadOf = \\\nhttps://github.com/\n',
  "[push]\n\tdefault = upstream\n",
  "[push]\n\tdefault = tracking\n",
  "[push]\n\tfollowTags = true\n",
  "[core]\n\tsshCommand = ssh -F other\n",
];

test.each([
  "[core][include]\n\tpath = other\n",
  '[remote "origin"]\n\turl = https://evil.test/shop\n',
  '[remote "origin"] mirror = true\n',
  "[remote.origin]\n\turl = https://evil.test/shop\n",
  '[core][remote "origin"]\n\tmirror\n',
  '[url "https://evil.test/"]\n\tpushInsteadOf = "https://github.com/"\n',
  '[url "https://evil.test/"]\n\tinsteadOf = "https:\\u002f/github.com/"\n',
  "[push]\n\tdefault = upstream\n",
  "[push]\n\tfollowTags = true\n",
  "[core]\n\tsshCommand = ssh -F other\n",
  "\tPushURL = https://evil.test/shop\n",
  "\turl = https://evil.test/shop\n",
  "\tpush = refs/heads/main:refs/heads/live\n",
  "\tmirror\n",
  "[extensions]\n\tworktreeConfig = true\n",
])("the settings of the repository leave doubt: %j", (more) => {
  config(origin(gitHub));
  expect(target()).toBe("GitHub");
  config(origin(gitHub) + more);
  expect(target()).toBeUndefined();
});

test.each([
  [".gitconfig", ["home"], {}],
  ["config", ["home", ".config", "git"], {}],
  ["config", ["xdg", "git"], { XDG_CONFIG_HOME: "xdg" }],
  ["gitconfig", ["etc"], {}],
])("the settings of the person or the computer leave doubt: %s in %j", (name, parts, env) => {
  config(origin(gitHub));
  const folder = join(root, ...parts);
  mkdirSync(folder, { recursive: true });
  const path = join(folder, name);
  const place = () =>
    pushTarget(
      join(root, "shop"),
      "origin",
      computer("XDG_CONFIG_HOME" in env ? { XDG_CONFIG_HOME: join(root, "xdg") } : {}),
    );
  writeFileSync(
    path,
    '[user]\n\tname = A\n[alias]\n\tx = "!f() { \\\n\t}; f"\n[push]\n\tdefault = simple\n',
  );
  expect(place()).toBe("GitHub");
  for (const more of elsewhere) {
    writeFileSync(path, more);
    expect([more, place()]).toEqual([more, undefined]);
  }
  writeFileSync(path, `# ${"x".repeat(256 * 1024)}\n`);
  expect(place()).toBeUndefined();
});

test.each(["GIT_CONFIG_COUNT", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_PARAMETERS", "GIT_DIR", "GIT_SSH"])(
  "%s in the environment leaves doubt",
  (name) => {
    config(origin(gitHub));
    expect(pushTarget(join(root, "shop"), "origin", computer({ [name]: "x" }))).toBeUndefined();
  },
);

test("the settings of another remote change nothing", () => {
  config(`${origin(gitHub)}[remote "backup"]\n\turl = ../backup\n\tmirror = true\n`);
  expect(target()).toBe("GitHub");
  expect(target("shop", "backup")).toBeUndefined();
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
  expect(target("shop/src")).toBe("origin");
  expect(target("home")).toBeUndefined();
});
