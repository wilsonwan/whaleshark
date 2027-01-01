import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import type { Call } from "./methods.ts";
import { git } from "./git-test-support.ts";
import {
  env,
  repo,
  root,
  open,
  stopScenes,
  useWorktreeScene,
  type Scene,
} from "./session-worktrees-test-support.ts";
import { TestClock } from "./test-sessions.ts";
import { markFile } from "./worktree-presence.ts";

useWorktreeScene();
const features = ["worktree-preparation"];
const list = () => git(env, repo, "worktree", "list", "--porcelain");
async function prepared(scene: Scene) {
  const preparation = randomUUID();
  const project = scene.project;
  const base = { kind: "current" } as const;
  await scene.call("settings.update", { prepareWorktrees: true }, features);
  expect(await scene.call("worktrees.prepare", { project, base, preparation }, features)).toEqual({
    accepted: true,
  });
  const ready = await vi.waitFor(
    async () => {
      const status = await scene.call(
        "worktrees.prepare",
        { project, base, preparation },
        features,
      );
      if (!status.accepted) return null;
      const folder = list()
        .split("\n")
        .find((line) => line.includes(".prepare-"))
        ?.slice(9);
      expect(folder).toBeTruthy();
      const admin = readFileSync(join(folder!, ".git"), "utf8").trim().slice(8);
      expect(existsSync(join(admin, markFile))).toBe(true);
      return { folder: folder!, admin };
    },
    { timeout: 10000 },
  );
  if (!ready) throw new Error("Git declined preparation before the checkout was ready");
  return {
    ...ready,
    preparation,
    release: () => scene.call("worktrees.release", { preparation }, features),
    start: () =>
      scene.call(
        "sessions.start",
        { project, agent: "test", worktree: { base, preparation, branch: "mine" } },
        features,
      ),
  };
}

async function removed(folder: string) {
  await vi.waitFor(
    () => {
      expect(existsSync(folder)).toBe(false);
      expect(list()).not.toContain(folder);
    },
    { timeout: 10000 },
  );
}

test.each(["release", "expiry", "disabled", "restart", "interrupted", "missing index"])(
  "an unused checkout loses only its own folder and registration after %s",
  async (reason) => {
    const clock = new TestClock();
    const scene = await open({ clock });
    const { folder, admin, release } = await prepared(scene);
    if (reason === "expiry") {
      clock.advance(299999);
      expect(existsSync(folder)).toBe(true);
      clock.advance(1);
    } else if (reason === "release") {
      await release();
      await release();
    } else if (reason === "disabled") {
      await scene.call("settings.update", { prepareWorktrees: false }, features);
    } else {
      await stopScenes();
      if (reason === "interrupted" || reason === "missing index") unlinkSync(join(admin, markFile));
      if (reason === "missing index") {
        unlinkSync(join(admin, "index"));
        writeFileSync(join(admin, "index.lock"), "");
        unlinkSync(join(folder, "a.txt"));
      }
      await (
        await open({ db: scene.db })
      ).recovered;
    }
    await removed(folder);
    expect(list()).toContain(repo);
  },
);

test.each(["a.txt", "new", ".env", "foreign"])(
  "preserve a checkout with unexpected %s",
  async (name) => {
    const scene = await open();
    const { folder, admin, release } = await prepared(scene);
    const changed = name === "foreign" ? join(admin, markFile) : join(folder, name);
    writeFileSync(changed, "mine");
    await release();
    await vi.waitFor(() => expect(scene.logs.join(" ")).toContain("Kept prepared worktree"), {
      timeout: 10000,
    });
    expect(readFileSync(changed, "utf8")).toBe("mine");
    expect(list()).toContain(folder);
  },
);

test.each(["global LFS filter", "conditional include"])(
  "an unused %s allows reuse and release",
  async (setting) => {
    const evidence = join(root, "filter-ran");
    if (setting === "global LFS filter") {
      for (const key of ["smudge", "clean", "process"])
        git(env, repo, "config", "--global", "filter.lfs." + key, `echo ran >> '${evidence}'; cat`);
      git(env, repo, "config", "--global", "filter.lfs.required", "true");
    } else {
      const included = join(root, "identity");
      git(env, repo, "config", "--file", included, "user.name", "Local author");
      git(env, repo, "config", "--global", `includeIf.gitdir:${repo}/.path`, included);
    }
    const scene = await open();
    const unused = await prepared(scene);
    await unused.release();
    await removed(unused.folder);
    const { admin, start } = await prepared(scene);
    const { session } = await start();
    const { folder } = await scene.details(session.id);
    expect(readFileSync(join(folder, ".git"), "utf8").trim()).toBe("gitdir: " + admin);
    expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("one\n");
    expect(existsSync(evidence)).toBe(false);
  },
);

test("release, expiry and restart leave a claimed checkout alone", async () => {
  const clock = new TestClock();
  const scene = await open({ clock });
  const { release, start, admin } = await prepared(scene);
  const { session } = await start();
  const { folder } = await scene.details(session.id);
  expect(readFileSync(join(folder, ".git"), "utf8").trim()).toBe("gitdir: " + admin);
  await release();
  clock.advance(300001);
  await stopScenes();
  await (
    await open({ db: scene.db })
  ).recovered;
  expect(list()).toContain(folder);
  expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("one\n");
});

test("only the preparing connection may release or claim a checkout", async () => {
  const scene = await open();
  const { folder, admin, preparation, start } = await prepared(scene);
  const other = {} as Call["transfers"];
  await scene.call("worktrees.release", { preparation }, features, other);
  const { session } = await scene.call(
    "sessions.start",
    {
      project: scene.project,
      agent: "test",
      worktree: { base: { kind: "current" }, branch: "other", preparation },
    },
    features,
    other,
  );
  expect(existsSync(folder)).toBe(true);
  expect(
    readFileSync(join((await scene.details(session.id)).folder, ".git"), "utf8"),
  ).not.toContain(admin);
  const mine = await start();
  expect(
    readFileSync(join((await scene.details(mine.session.id)).folder, ".git"), "utf8"),
  ).toContain(admin);
});

test("an unexpected edit prevents reuse and survives an ordinary start", async () => {
  const scene = await open();
  const { folder, start } = await prepared(scene);
  writeFileSync(join(folder, "a.txt"), "keep this");
  const { session } = await start();
  expect(readFileSync(join((await scene.details(session.id)).folder, "a.txt"), "utf8")).toBe(
    "one\n",
  );
  await vi.waitFor(() => expect(scene.logs.join(" ")).toContain("modified, untracked or ignored"));
  expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("keep this");
});

test("changing HEAD protects a temporary checkout even at the same commit", async () => {
  const scene = await open();
  const { folder, release } = await prepared(scene);
  git(env, folder, "switch", "-c", "saved");
  await release();
  await vi.waitFor(() => expect(scene.logs.join(" ")).toContain("HEAD is no longer detached"));
  expect(list()).toContain(folder);
  expect(git(env, folder, "branch", "--show-current").trim()).toBe("saved");
});

test("a restarted server remembers the setting and older starts ignore a pending preparation", async () => {
  const first = await open();
  await first.call("settings.update", { prepareWorktrees: true }, features);
  await stopScenes();
  const scene = await open({ db: first.db });
  await scene.recovered;
  const preparation = randomUUID();
  const project = scene.project;
  const base = { kind: "current" } as const;
  expect(await scene.call("worktrees.prepare", { preparation, project, base }, features)).toEqual({
    accepted: true,
  });
  await vi.waitFor(() => expect(list()).toContain(".prepare-"));
  await scene.start({ branch: "ordinary" });
  expect(list()).toContain(".prepare-");
  await scene.call("worktrees.release", { preparation }, features);
  await vi.waitFor(() => expect(list()).not.toContain(".prepare-"));
  expect(list()).toContain("refs/heads/ordinary");
});
