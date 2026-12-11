import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isBranchName, isBranchPrefix } from "@whaleshark/protocol";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { initRepository, testGitEnvironment } from "./git-test-support.ts";
import {
  branchFolderName,
  branchSlug,
  maxNameSuffix,
  repositoryFolderName,
  suffixed,
} from "./worktree-names.ts";

describe("branchSlug", () => {
  test.each([
    ["Fix the login redirect", "fix-the-login-redirect"],
    ["Fix the login page redirect loop on Safari now", "fix-the-login-page-redirect-loop"],
    ["  --Add   OAuth2!! support__please  ", "add-oauth2-support-please"],
    ["ログインを直して", "session"],
    ["", "session"],
    ["!!!", "session"],
    ["Café crème", "caf-cr-me"],
    ["internationalization localization accessibility", "internationalization-localization"],
    ["supercalifragilisticexpialidociousandmorewords", "supercalifragilisticexpialidociousandmor"],
  ])("%j gives %j", (hint, slug) => {
    expect(branchSlug(hint)).toBe(slug);
  });

  test("reads only the first 500 characters of the hint", () => {
    expect(branchSlug(`${"日".repeat(500)}fix`)).toBe("session");
    expect(branchSlug(`${"日".repeat(499)}fix`)).toBe("f");
  });

  test("is at most 40 bytes and cut at a dash where there is one", () => {
    const slug = branchSlug("aaaaaaaaaa bbbbbbbbbb cccccccccc dddddddddd eeee");
    expect(slug).toBe("aaaaaaaaaa-bbbbbbbbbb-cccccccccc");
    expect(branchSlug("a".repeat(39) + " b")).toBe("a".repeat(39));
    expect(branchSlug("a".repeat(40) + " b")).toBe("a".repeat(40));
  });
});

describe("folder names", () => {
  test.each([
    ["ws/fix-login", "ws-fix-login"],
    ["ws/café crème", "ws-caf-cr-me"],
    ["..hidden/name", "hidden-name"],
    ["-dash", "dash"],
    ["a//b", "a-b"],
    ["日本", "worktree"],
    [".", "worktree"],
  ])("the branch %j gives the folder %j", (branch, folder) => {
    expect(branchFolderName(branch)).toBe(folder);
  });

  test("a folder name is cut to 64 bytes", () => {
    expect(branchFolderName("x".repeat(100))).toBe("x".repeat(64));
    expect(repositoryFolderName(`/srv/${"r".repeat(100)}`)).toBe("r".repeat(64));
  });

  test("the repository's folder is named after its top folder", () => {
    expect(repositoryFolderName("/home/ada/my app")).toBe("my-app");
    expect(repositoryFolderName("/home/ada/.dotfiles")).toBe("dotfiles");
    expect(repositoryFolderName("/")).toBe("repository");
    expect(repositoryFolderName("/srv/日本")).toBe("repository");
  });

  test(`suffixes run from -2 to -${maxNameSuffix}`, () => {
    const names = [...suffixed("ws/a")];
    expect(names).toHaveLength(maxNameSuffix);
    expect(names.slice(0, 3)).toEqual(["ws/a", "ws/a-2", "ws/a-3"]);
    expect(names.at(-1)).toBe("ws/a-99");
  });
});

describe("branch names as Git checks them", () => {
  const root = mkdtempSync(join(tmpdir(), "ws-"));
  const env = testGitEnvironment(root);
  const repo = join(root, "repo");
  initRepository(env, repo);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const gitTakes = (name: string) =>
    spawnSync("git", ["check-ref-format", "--branch", name], { cwd: repo, env }).status === 0;

  test.each([
    "main",
    "ws/fix-login",
    "a/b/c",
    "é",
    "it's",
    'say-"hi"',
    "-dash",
    "HEAD",
    "@",
    "a..b",
    "a.lock",
    "a/.b",
    "a/",
    "/a",
    "a//b",
    "a.",
    "a b",
    "a~b",
    "a^b",
    "a:b",
    "a?b",
    "a*b",
    "a[b",
    "a\\b",
    "a@{b",
    "a@b",
    "a\u0001b",
    "a\u007fb",
    "a.lock/b",
    ".a",
    "a\u0085b",
  ])("%j: isBranchName agrees with git check-ref-format --branch", (name) => {
    expect(isBranchName(name)).toBe(gitTakes(name));
  });

  test.each(["", "ws/", "ada.", "a-", "x/y/", "ws.lock/", "ws/.", ".ws/", "a..", "/ws", "-ws/"])(
    "the prefix %j is allowed exactly when Git takes it with a slug after it",
    (prefix) => {
      expect(isBranchPrefix(prefix)).toBe(
        gitTakes(`${prefix}session`) && gitTakes(`${prefix}fix-2`),
      );
    },
  );

  test("a prefix of more than 50 bytes is refused", () => {
    expect(isBranchPrefix("p".repeat(50))).toBe(true);
    expect(isBranchPrefix("p".repeat(51))).toBe(false);
  });
});
