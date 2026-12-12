import { expect, test, vi } from "vite-plus/test";
import { Forges } from "./forge.ts";
import { repository, standIn } from "./forge-test-support.ts";
import { gitRunner } from "./git-run.ts";
import { GitTargets } from "./git-target.ts";
import { git, initRepository, testGitEnvironment } from "./git-test-support.ts";
import { memoryDatabase } from "./test-connection.ts";
import { folder, root, useSessionServers } from "./test-session-server.ts";

useSessionServers();

test("only the four GitHub URL forms identify a repository, without credentials", () => {
  const gh = standIn(root);
  for (const prefix of [
    "https://github.com/",
    "https://user:secret@github.com/",
    "ssh://git@github.com/",
    "ssh://git@ssh.github.com:443/",
    "git@github.com:",
  ]) {
    for (const suffix of ["", ".git", "/", ".git/"]) {
      expect(gh.forge.repositoryOf(`${prefix}acme/widget${suffix}`)).toEqual(repository);
    }
  }
  const owner = "a".repeat(37) + "-1";
  const name = "B._-" + "1".repeat(96);
  expect(gh.forge.repositoryOf(`git@github.com:${owner}/${name}.git/`)).toEqual({
    host: "github.com",
    owner,
    name,
  });
  for (const url of [
    "https://gitlab.com/acme/widget",
    "git@work-github:acme/widget",
    "/acme/widget",
    "git://github.com/acme/widget",
    "ssh://git@ssh.github.com/acme/widget",
    "ssh://git@github.com:443/acme/widget",
    "https://github.com:443/acme/widget",
    "https://github.com@other.org/acme/widget",
    "https://evil.com\\@github.com/acme/widget",
    "https://github.com/acme/widget?foo",
    "https://github.com/a/../acme/widget",
    "https://github.com/acme/wi\ndget",
    ...[
      "-a/x",
      "a-/x",
      "a--b/x",
      "ac_me/x",
      "a/.",
      "a/..",
      "a/./",
      "a/.git",
      "a/...git",
      "a/x//",
      "a/x%20",
      "/x",
      "a/",
      `${owner}a/x`,
      `a/${name}1`,
    ].map((path) => `https://github.com/${path}`),
  ])
    expect(gh.forge.repositoryOf(url), url).toBeNull();
  expect(gh.calls()).toEqual([]);
});

test("the folder follows Git's actual push remote, first push URL and rewrite rules", async () => {
  const { forge, clock, request, calls } = standIn(root);
  const env = testGitEnvironment(root);
  const db = memoryDatabase();
  const runGit = vi.fn(gitRunner({ environment: async () => env, clock }));
  const targets = new GitTargets({ db, projects: { get: () => ({ path: folder }) } });
  const forges = new Forges({
    runGit,
    targets,
    clock,
    forges: [forge],
    notOnForge: "This repository's remote is not on GitHub.",
  });
  const lookup = () => forges.forTarget({ project: "project" }, request());
  const configure = (...args: string[]) => git(env, folder, "config", ...args);
  try {
    await expect(lookup()).rejects.toMatchObject({ code: "not_a_repository" });
    initRepository(env, folder);
    await expect(lookup()).rejects.toMatchObject({ code: "no_remote" });
    configure("remote.bad=name.url", "git@github.com:ignore/this");
    await expect(lookup()).rejects.toMatchObject({ code: "no_remote" });
    configure("remote.origin.url", "git@work-github:acme/widget");
    await expect(lookup()).rejects.toMatchObject({
      code: "not_on_forge",
      message: "This repository's remote is not on GitHub.",
    });
    configure("remote.up.url", "https://github.com/a/up");
    configure("remote.other.url", "https://github.com/a/other");
    configure("remote.fork.url", "https://gitlab.com/a/read");
    configure("remote.fork.pushurl", "https://user:secret@github.com/acme/widget.git");
    configure("--add", "remote.fork.pushurl", "git@github.com:wrong/repo");
    configure("branch.main.remote", "up");
    expect((await lookup()).repository.name).toBe("up");
    configure("remote.pushDefault", "other");
    expect((await lookup()).repository.name).toBe("other");
    configure("branch.main.pushRemote", "fork");
    const result = await lookup();
    expect(runGit.mock.calls.at(-1)?.[0].args).toEqual([
      "remote",
      "get-url",
      "--push",
      "--end-of-options",
      "fork",
    ]);
    expect(result.forge).toBe(forge);
    expect(result.repository).toEqual(repository);
    configure("--unset-all", "remote.fork.pushurl");
    configure("url.git@github.com:acme/.pushInsteadOf", "https://gitlab.com/a/");
    expect((await lookup()).repository.name).toBe("read");
    expect(calls()).toEqual([]);
  } finally {
    db.close();
  }
});
