import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { GitReader } from "../git.ts";
import { GitTargets } from "../git-target.ts";
import { gitRunner } from "../git-run.ts";
import {
  commitAll,
  git,
  initRepository,
  testGitEnvironment,
  write,
  type GitEnvironment,
} from "../git-test-support.ts";
import { memoryDatabase } from "../test-connection.ts";
import { systemSessionClock } from "../timeline.ts";
import { FilePoints, type Folder } from "./file-points.ts";
import { FolderFiles } from "./folder-files.ts";
import { PointStore } from "./store.ts";
import { workingTrees } from "./working-tree.ts";

let root: string;
let work: string;
let env: GitEnvironment;
let points: FilePoints;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ws-points-")));
  work = join(root, "work");
  env = testGitEnvironment(root);
  initRepository(env, work);
  points = new FilePoints({
    git: gitRunner({ environment: () => Promise.resolve(env), clock: systemSessionClock }),
    clock: systemSessionClock,
    dataDir: join(root, "data"),
  });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const at = (path: string) => join(work, path);
const text = (path: string) => (existsSync(at(path)) ? readFileSync(at(path), "utf8") : undefined);

const folder = (trusted = true): Folder => ({
  root: work,
  gitDir: join(work, ".git"),
  repository: join(work, ".git"),
  working: work,
  trusted,
});

const files = (tree: string) =>
  git(env, work, "ls-tree", "-r", "--name-only", tree).split("\n").filter(Boolean);

async function back(tree: string, where = folder()) {
  const now = await points.take(where);
  const changes = await points.allowed(where, now, tree);
  await points.restore(where, now, changes);
  return changes.map(({ path }) => path);
}

/** A program that leaves a mark when it runs, and passes its input on. */
function marker(name: string) {
  const program = join(root, name);
  const mark = join(root, `${name}-ran`);
  write(root, name, `#!/bin/sh\ntouch '${mark}'\ncat\n`);
  chmodSync(program, 0o755);
  return { program, ran: () => existsSync(mark), forget: () => rmSync(mark, { force: true }) };
}

test.each(["before", "after"])(
  "background work protects a repository created %s the command starts",
  async (when) => {
    let current: Folder | undefined;
    const files = new FolderFiles({
      points,
      store: new PointStore(memoryDatabase()),
      clock: systemSessionClock,
      folder: async () => current,
      log: () => {},
    });
    files.turnStarted("a", 1, "a", when === "after");
    await files.settled("a");
    if (when === "before") current = folder();
    files.backgroundChanged("a", "a");
    await files.settled("a");
    if (when === "after") current = folder();
    files.turnEnded("a");
    await files.settled("a");
    expect(files.othersWork("b", "b", work)).toBe(true);
    files.backgroundChanged("a", undefined);
    expect(files.othersWork("b", "b", work)).toBe(false);
  },
);

describe("why files stay", () => {
  let current: Folder | null | undefined;
  let looks: number;
  let store: PointStore;
  let files: FolderFiles;

  beforeEach(() => {
    current = folder();
    looks = 0;
    const db = memoryDatabase();
    db.exec(`
      INSERT INTO projects (id, name, path, trust) VALUES ('p1', 'API', '/srv/api', 'trusted');
      INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq)
        VALUES ('s', 'p1', 'one', 'Files', 'done', 0, 0, 0)`);
    store = new PointStore(db);
    files = new FolderFiles({
      points,
      store,
      clock: systemSessionClock,
      folder: async () => {
        looks++;
        return current;
      },
      log: () => {},
    });
  });

  function begin(turn: number, at = Date.now()) {
    store.begin("s", turn, at);
    files.turnStarted("s", turn, "s", true);
  }

  async function keep(turn: number, at?: number) {
    begin(turn, at);
    await files.settled("s");
  }

  test("an edit of the same size in the second of the last commit is kept", async () => {
    const second = Math.floor(Date.now() / 1000) - 60;
    git(env, work, "config", "core.trustctime", "false");
    write(work, "dirty", "start\n");
    utimesSync(at("dirty"), second, second);
    commitAll(env, work);
    utimesSync(join(work, ".git/index"), second, second);
    write(work, "dirty", "dirty\n");
    utimesSync(at("dirty"), second, second);
    await keep(1);
    write(work, "dirty", "dirty\nmore\n");
    files.turnEnded("s");
    await files.settled("s");
    const review = await files.comparison("s", 1);
    expect(git(env, work, "show", review.trees!.from + ":dirty")).toBe("dirty\n");
  });

  test("reviews keep further dirty and personal edits, excluding a merge and private files", async () => {
    write(work, "dirty", "start\n");
    write(work, ".gitignore", "ignored\n");
    commitAll(env, work);
    const branch = git(env, work, "branch", "--show-current").trim();
    git(env, work, "checkout", "-qb", "incoming");
    write(work, "incoming", "from branch\n");
    write(work, "untouched", "other\n");
    commitAll(env, work);
    git(env, work, "checkout", "-q", branch);
    write(work, "dirty", "dirty\n");
    write(work, "personal", "outside\n");
    await keep(1);
    git(env, work, "merge", "--no-ff", "-m", "Merge", "incoming");
    write(work, "dirty", "dirty\nmore\n");
    write(work, "personal", "outside\nmine\n");
    write(work, "incoming", "from branch\nlocal\n");
    write(work, "ignored");
    write(work, ".env", "KEY=example");
    write(work, "huge");
    truncateSync(at("huge"), 51 * 1024 * 1024);
    const state = () =>
      ["status --porcelain", "log --oneline", "branch -v", "diff --cached"].map((args) =>
        git(env, work, ...args.split(" ")),
      );
    const before = state();
    files.turnEnded("s");
    await files.settled("s");
    expect(state()).toEqual(before);
    const review = await files.comparison("s", 1);
    expect(review.result).toMatchObject({
      state: "ready",
      files: ["dirty", "incoming", "personal"].map((path) => ({
        path,
        change: "modified",
        uncertain: true,
      })),
    });
    expect(git(env, work, "show", review.trees!.from + ":incoming")).toBe("from branch\n");
    expect(git(env, work, "show", review.trees!.from + ":dirty")).toBe("dirty\n");
    current = folder(false);
    expect((await files.comparison("s")).result.state).toBe("unavailable");
    const remote = join(root, "bare");
    git(env, work, "init", "--bare", remote);
    git(env, work, "push", remote, "--all");
    expect(git(env, remote, "for-each-ref", "refs/whaleshark")).toBe("");
  });

  test.each(["fast-forward", "merge commit", "worktree"])(
    "a %s keeps commits made on a branch during the turn",
    async (how) => {
      write(work, "base");
      commitAll(env, work);
      await keep(1);
      const other = how === "worktree" ? join(root, "other") : work;
      if (other === work) git(env, work, "checkout", "-qb", "feature");
      else git(env, work, "worktree", "add", "-qb", "feature", other);
      write(other, "first", "one\n");
      commitAll(env, other);
      write(other, "second", "two\n");
      commitAll(env, other);
      if (other === work) git(env, work, "checkout", "-q", "main");
      const mode = how === "merge commit" ? "--no-ff" : "--ff-only";
      git(env, work, "merge", mode, "-m", "Join", "feature");
      files.turnEnded("s");
      await files.settled("s");
      const { result } = await files.comparison("s");
      expect(result.files).toEqual([
        { path: "first", change: "added", uncertain: true },
        { path: "second", change: "added", uncertain: true },
      ]);
      expect(result.incomplete).toBeFalsy();
    },
  );

  test.each(["checkout", "reset", "stash", "recommit"])(
    "a local commit stays visible after a %s",
    async (action) => {
      write(work, "base");
      commitAll(env, work);
      await keep(1);
      if (action === "recommit") {
        write(work, "local", "first draft\n");
        commitAll(env, work);
      }
      write(work, "local", "mine\n");
      commitAll(env, work);
      if (action === "checkout") git(env, work, "checkout", "-qb", "feature");
      if (action === "reset") git(env, work, "reset");
      if (action === "stash") {
        write(work, "local", "mine\nmore\n");
        git(env, work, "stash");
        git(env, work, "stash", "pop");
      }
      if (action === "recommit") {
        git(env, work, "reset", "--soft", "HEAD~1");
        commitAll(env, work, "again");
      }
      files.turnEnded("s");
      await files.settled("s");
      const { result } = await files.comparison("s");
      expect(result.files).toEqual([{ path: "local", change: "added", uncertain: true }]);
      expect(result.incomplete).toBeFalsy();
    },
  );

  test.each(["stay", "merge back"])("a checkout keeps later edits (%s)", async (action) => {
    write(work, "base");
    commitAll(env, work);
    git(env, work, "checkout", "-qb", "feature");
    write(work, "other");
    write(work, "both", "their line\n");
    commitAll(env, work);
    git(env, work, "checkout", "-q", "main");
    await keep(1);
    git(env, work, "checkout", "-q", "feature");
    write(work, "both", "their line\nmy line\n");
    if (action === "merge back") {
      commitAll(env, work);
      git(env, work, "checkout", "-q", "main");
      git(env, work, "merge", "--ff-only", "feature");
    }
    files.turnEnded("s");
    await files.settled("s");
    const { result, trees } = await files.comparison("s");
    expect(result.files).toEqual([{ path: "both", change: "modified", uncertain: true }]);
    expect(git(env, work, "show", trees!.from + ":both")).toBe("their line\n");
  });

  test.each(["pull", "rebase"])(
    "a %s does not count towards the 62 local lines",
    async (action) => {
      write(work, "one", "original\n");
      write(work, "two", "original\n");
      commitAll(env, work);
      const other = join(root, "incoming");
      git(env, work, "clone", "-q", work, other);
      write(other, "one", "upstream\n");
      write(other, "third", "incoming\n");
      commitAll(env, other);
      if (action === "rebase") {
        write(work, "already", "local\n");
        commitAll(env, work);
      }
      write(work, "before", "private work\n");
      await keep(1);
      expect((await files.comparison("s")).result.state).toBe("pending");
      git(env, work, "pull", action === "pull" ? "--ff-only" : "--rebase", other, "HEAD");
      write(work, "command", "one\n".repeat(60));
      write(work, "one", "upstream\nmine\n");
      git(env, work, "add", "one", "command");
      git(env, work, "commit", "-qm", "Changes");
      write(work, "two", "original\nmore\n");
      files.turnEnded("s");
      await files.settled("s");
      const review = await files.comparison("s");
      expect(review.result.files.map((file) => file.path)).toEqual(["command", "one", "two"]);
      expect(review.result.incomplete).toBeUndefined();
      const reader = new GitReader({
        runGit: gitRunner({ environment: () => Promise.resolve(env), clock: systemSessionClock }),
        clock: systemSessionClock,
        targets: new GitTargets({ db: store.db, projects: { get: () => ({ path: work }) } }),
        log: () => {},
      });
      const diffs = await Promise.all(
        review.result.files.map(({ path }) => reader.turnDiff("s", path, review.trees!)),
      );
      expect(diffs.map((diff) => [diff.added, diff.removed])).toEqual([
        [60, 0],
        [1, 0],
        [1, 0],
      ]);
      expect(diffs[1]?.diff.hunks?.[0]?.lines.at(-1)?.text).toBe("mine");
      git(env, work, "checkout", "-qb", "later");
      commitAll(env, work);
      expect(await files.comparison("s", 1)).toEqual(review);
      expect((await files.comparison("s", 2)).result.selected).toBeNull();
    },
  );

  test("a local conflict resolution is visible but an overlapping merge is incomplete", async () => {
    write(work, "both", "base\n");
    commitAll(env, work);
    const branch = git(env, work, "branch", "--show-current").trim();
    git(env, work, "checkout", "-qb", "incoming");
    write(work, "both", "theirs\n");
    write(work, "other", "from them\n");
    commitAll(env, work);
    git(env, work, "checkout", "-q", branch);
    write(work, "both", "ours\n");
    commitAll(env, work);
    await keep(1);
    expect(() => git(env, work, "merge", "incoming")).toThrow();
    write(work, "both", "resolved\n");
    git(env, work, "add", "both");
    files.turnEnded("s");
    await files.settled("s");
    const review = await files.comparison("s");
    expect(review.result).toMatchObject({
      state: "ready",
      incomplete: true,
      files: [{ path: "both", change: "modified", uncertain: true }],
    });
    expect(git(env, work, "show", review.trees!.from + ":both")).toBe("theirs\n");
    expect(git(env, work, "show", review.trees!.to + ":both")).toBe("resolved\n");
  });

  test("only net changes count and no more than 500 paths are listed", async () => {
    write(work, "gone", "delete\n");
    write(work, "same", "start\n");
    commitAll(env, work);
    await keep(1);
    rmSync(at("gone"));
    write(work, "same", "replace\n");
    write(work, "same", "start\n");
    for (let i = 0; i < 500; i++) write(work, "x" + i);
    files.turnEnded("s");
    await files.settled("s");
    const { result } = await files.comparison("s");
    expect(result.files).toHaveLength(500);
    expect(result.more).toBe(true);
    expect(result.files[0]).toEqual({ path: "gone", change: "deleted", uncertain: true });
    expect(result.files.some((file) => file.path === "same")).toBe(false);
  });

  async function reasons() {
    const before = files.before("s");
    return Promise.all(
      store.turns("s", 0).map(async (turn) => {
        const { target, stay } = await before(turn);
        return target ? "files" : stay;
      }),
    );
  }

  test("a turn whose agent used a tool before the copy was done has none", async () => {
    begin(1);
    files.toolStarted("s");
    expect(await reasons()).toEqual([undefined]);
    await files.settled("s");
    await keep(2);
    expect(await reasons()).toEqual(["not-kept", "files"]);
  });

  test("another working tree or other trust keeps the files where they are", async () => {
    await keep(1);
    current = folder(false);
    expect(await reasons()).toEqual(["trust-changed"]);
    current = { ...folder(false), root: join(root, "other") };
    expect(await reasons()).toEqual(["other-folder"]);
    current = { ...folder(), gitDir: join(root, "other") };
    expect(await reasons()).toEqual(["other-folder"]);
    current = folder();
    expect(await reasons()).toEqual(["files"]);
  });

  test("a folder outside a repository counts first, and an unknown one gives no reason", async () => {
    await keep(1, 0);
    await keep(2);
    expect(await reasons()).toEqual(["too-old", "files"]);
    current = null;
    expect(await reasons()).toEqual(["no-repository", "no-repository"]);
    current = undefined;
    expect(await reasons()).toEqual([undefined, undefined]);
  });

  test("turns before the newest 50 are too old, and all turns take one look", async () => {
    await keep(1);
    for (let turn = 2; turn <= 51; turn++) store.begin("s", turn, Date.now());
    await files.hold("s");
    looks = 0;
    expect(await reasons()).toEqual(["too-old", ...Array.from({ length: 50 }, () => "not-kept")]);
    expect(looks).toBe(1);
  });

  test("only Git itself says that a folder is in no repository", async () => {
    const run = gitRunner({ environment: () => Promise.resolve(env), clock: systemSessionClock });
    let where = root;
    let stderr: string | undefined;
    const look = workingTrees({
      git: async (command) =>
        stderr === undefined
          ? run(command)
          : { code: 128, stdout: Buffer.alloc(0), stderr, cut: false },
      targets: { folder: async () => where },
      clock: systemSessionClock,
      trusted: () => true,
    });
    expect(await look("s")).toBeNull();
    where = work;
    expect(await look("s")).toEqual(folder());
    stderr = `fatal: detected dubious ownership in repository at '${work}'`;
    expect(await look("s")).toBeUndefined();
    stderr = undefined;
    where = join(root, "gone");
    expect(await look("s")).toBeUndefined();
  });
});

function seedPrivateIndex(suffix: string) {
  const name = createHash("sha256").update(folder().gitDir).digest("hex").slice(0, 32);
  const indexes = join(root, "data", "file-points");
  mkdirSync(indexes, { recursive: true });
  copyFileSync(at(".git/index"), join(indexes, name + suffix));
}

describe("bringing files back", () => {
  test.each([
    { action: "edit", selective: false },
    { action: "deletion", selective: false },
    { action: "edit", selective: true },
    { action: "deletion", selective: true },
  ])(
    "rollback protects a late $action and restores unrelated files (selective: $selective)",
    async ({ action, selective }) => {
      const run = gitRunner({ environment: () => Promise.resolve(env), clock: systemSessionClock });
      const old = "old\n1\n2\n3\n4\n";
      const mine = old + "mine\n";
      let recovering = false;
      const keeper = new FilePoints({
        clock: systemSessionClock,
        dataDir: root,
        git: async (command) => {
          const { args } = command;
          if (recovering && (args.includes("apply") || args.includes("-u"))) {
            recovering = false;
            if (action === "deletion") rmSync(at("a"));
            else write(work, "a", mine);
          }
          return run(command);
        },
      });
      write(work, "a", old);
      write(work, "b", "old");
      write(work, "c", "old");
      const target = await keeper.take(folder());
      write(work, "a", old.replace("old", "new"));
      write(work, "b", "new");
      write(work, "c", "new");
      const now = await keeper.take(folder());
      const rollback = await keeper.restore(
        folder(),
        now,
        await keeper.allowed(folder(), now, target),
      );
      if (selective) write(work, "c", "mine");
      recovering = true;
      await rollback!();
      expect(text("a")).toBe(action === "deletion" ? undefined : mine);
      expect(text("b")).toBe("new");
      expect(text("c")).toBe(selective ? "mine" : "new");
    },
  );

  test("a failed conversation commit keeps edits made after checkout", async () => {
    const files = new FolderFiles({
      points,
      store: new PointStore(memoryDatabase()),
      clock: systemSessionClock,
      folder: async () => folder(),
      log: () => {},
    });
    write(work, "a", "old");
    write(work, "b", "old");
    write(work, "sub/file", "old");
    const target = await points.take(folder());
    write(work, "a", "new");
    write(work, "b", "new");
    write(work, "c", "new");
    rmSync(at("sub"), { recursive: true });
    write(work, "sub", "new");
    const now = await points.take(folder());
    const changes = await points.allowed(folder(), now, target);
    await expect(
      files.apply("s", { folder: folder(), now, changes }, () => {
        rmSync(at("b"));
        write(work, "c", "mine");
        write(work, "sub/file", "mine");
        throw new Error("Could not commit");
      }),
    ).rejects.toThrow("Could not commit");
    expect(["a", "b", "c", "sub/file"].map(text)).toEqual(["new", undefined, "mine", "mine"]);
  });

  test.skipIf(process.getuid?.() === 0)(
    "keeps both edits when Git cannot replace the second file",
    async () => {
      write(work, "a", "old");
      write(work, "sub/file", "old");
      const tree = await points.take(folder());
      write(work, "a", "newer");
      write(work, "sub/file", "newer");
      chmodSync(at("sub"), 0o555);
      try {
        await expect(back(tree)).rejects.toThrow("read-tree");
        expect(text("a")).toBe("newer");
        expect(text("sub/file")).toBe("newer");
      } finally {
        chmodSync(at("sub"), 0o755);
      }
      await back(tree);
      expect(text("a")).toBe("old");
      expect(text("sub/file")).toBe("old");
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    "recovers a file hidden by the restored ignore rules",
    async () => {
      write(work, ".gitignore", "a\n");
      write(work, "sub/file", "old");
      const tree = await points.take(folder());
      write(work, ".gitignore", "");
      write(work, "a", "mine");
      write(work, "sub/file", "edited");
      chmodSync(at("sub"), 0o555);
      try {
        await expect(back(tree)).rejects.toThrow();
        expect(text(".gitignore")).toBe("");
        expect(text("a")).toBe("mine");
        expect(text("sub/file")).toBe("edited");
      } finally {
        chmodSync(at("sub"), 0o755);
      }
    },
  );

  test("keeps the edit when a required smudge filter fails", async () => {
    write(work, ".gitattributes", "sub/file filter=broken\n");
    git(env, work, "config", "filter.broken.clean", "cat");
    git(env, work, "config", "filter.broken.smudge", "false");
    git(env, work, "config", "filter.broken.required", "true");
    write(work, "sub/file", "old");
    const tree = await points.take(folder());
    write(work, "sub/file", "edited");
    await expect(back(tree)).rejects.toThrow();
    expect(text("sub/file")).toBe("edited");
  });

  test.skipIf(process.getuid?.() === 0)(
    "rejects a failed deletion even when Git exits successfully",
    async () => {
      write(work, "a", "old");
      const tree = await points.take(folder());
      write(work, "a", "edited");
      write(work, "sub/file", "mine");
      chmodSync(at("sub"), 0o555);
      try {
        await expect(back(tree)).rejects.toThrow();
        expect(text("a")).toBe("edited");
        expect(text("sub/file")).toBe("mine");
      } finally {
        chmodSync(at("sub"), 0o755);
      }
    },
  );

  test("protects an oversized file after it is unstaged", async () => {
    const tree = await points.take(folder());
    write(work, "video", "small");
    await points.take(folder());
    const size = 50 * 1024 * 1024 + 1;
    truncateSync(at("video"), size);
    git(env, work, "add", "video");
    expect(files(await points.take(folder()))).toContain("video");
    git(env, work, "rm", "--cached", "video");
    expect(await back(tree)).toEqual([]);
    expect(lstatSync(at("video")).size).toBe(size);
  });

  test("leaves a new file alone when it grows past 50 MiB between points", async () => {
    const tree = await points.take(folder());
    write(work, "video", "small");
    const small = await points.take(folder());
    expect(files(small)).toContain("video");
    const size = 50 * 1024 * 1024 + 1;
    truncateSync(at("video"), size);
    expect(await back(tree)).toEqual([]);
    expect(await back(small)).toEqual([]);
    expect(lstatSync(at("video")).size).toBe(size);
  });

  test("can go back after an interrupted restore left its target index locked", async () => {
    write(work, "a", "old");
    const tree = await points.take(folder());
    const indexes = join(root, "data", "file-points");
    const [index] = readdirSync(indexes);
    write(indexes, `${index}.target.lock`);
    const before = readdirSync(indexes);
    write(work, "a", "newer");
    await back(tree);
    expect(text("a")).toBe("old");
    expect(readdirSync(indexes)).toEqual(before);
  });

  test.each(["fresh", "upgraded"])(
    "restores edits to an assume-unchanged file with a %s index",
    async (state) => {
      write(work, "config", "default");
      commitAll(env, work);
      git(env, work, "update-index", "--assume-unchanged", "config");
      const index = readFileSync(at(".git/index"));
      if (state === "upgraded") seedPrivateIndex(".v2");
      write(work, "config", "mine");
      const tree = await points.take(folder());
      write(work, "config", "agent");
      await back(tree);
      expect(text("config")).toBe("mine");
      expect(readFileSync(at(".git/index"))).toEqual(index);
    },
  );

  test("restores what changed, went away and is new, and leaves the index and branch alone", async () => {
    write(work, "a.txt", "a\n");
    write(work, "deep/b.txt", "b\n");
    commitAll(env, work);
    write(work, "a.txt", "staged\n");
    git(env, work, "add", "a.txt");
    const tree = await points.take(folder());
    write(work, "a.txt", "later\n");
    rmSync(at("deep"), { recursive: true });
    write(work, "new/c.txt", "c\n");
    const index = readFileSync(at(".git/index"));
    const head = git(env, work, "rev-parse", "HEAD");

    expect((await back(tree)).sort()).toEqual(["a.txt", "deep/b.txt", "new/c.txt"]);
    expect([text("a.txt"), text("deep/b.txt"), existsSync(at("new"))]).toEqual([
      "staged\n",
      "b\n",
      false,
    ]);
    expect(readFileSync(at(".git/index"))).toEqual(index);
    expect(git(env, work, "rev-parse", "HEAD")).toBe(head);
    expect(await points.take(folder())).toBe(tree);
  });

  test("works in a repository without a commit", async () => {
    write(work, "a.txt", "one\n");
    const tree = await points.take(folder());
    write(work, "a.txt", "two\n");
    await back(tree);
    expect(text("a.txt")).toBe("one\n");
  });

  test("changes nothing when a file changed after the plan", async () => {
    write(work, "a.txt", "one\n");
    write(work, "b.txt", "one\n");
    const tree = await points.take(folder());
    write(work, "a.txt", "two\n");
    write(work, "b.txt", "two\n");
    const now = await points.take(folder());
    const changes = await points.changes(folder(), now, tree);
    write(work, "b.txt", "three\n");
    await expect(points.restore(folder(), now, changes)).rejects.toThrow("changed in the meantime");
    expect([text("a.txt"), text("b.txt")]).toEqual(["two\n", "three\n"]);
  });
});

describe("files that are never kept, changed or removed", () => {
  const key = "-----BEGIN OPENSSH PRIVATE KEY-----\nmade up\n";

  test("an absent sparse key stays out of points while ordinary sparse files remain", async () => {
    write(work, "outside/deploy", key);
    write(work, "outside/config", "ordinary");
    write(work, "inside/file", "present");
    commitAll(env, work);
    git(env, work, "sparse-checkout", "set", "--cone", "inside");
    expect(existsSync(at("outside"))).toBe(false);
    const tree = await points.take(folder());
    expect(files(tree)).toEqual(["inside/file", "outside/config"]);
    expect(await points.take(folder())).toBe(tree);
    expect(existsSync(at("outside"))).toBe(false);
  });

  test("an unchanged key in the old snapshot index is excluded after upgrade", async () => {
    write(work, "deploy", key);
    commitAll(env, work);
    seedPrivateIndex("");
    expect(files(await points.take(folder()))).not.toContain("deploy");
  });

  test("going back to an old point leaves replaced and deleted keys alone", async () => {
    write(work, "deploy", key);
    write(work, "deleted", key);
    const before = "before\n".repeat(30000);
    write(work, "ordinary", before);
    commitAll(env, work);
    const old = git(env, work, "write-tree").trim();
    write(work, "deploy", "replacement");
    rmSync(at("deleted"));
    write(work, "ordinary", "after");
    expect(await back(old)).toEqual(["ordinary"]);
    expect(text("deploy")).toBe("replacement");
    expect(text("deleted")).toBeUndefined();
    expect(text("ordinary")).toBe(before);
  });

  test("a tracked file that becomes a key between points", async () => {
    write(work, "deploy", "ordinary\n");
    commitAll(env, work);
    const first = await points.take(folder());
    expect(files(first)).toContain("deploy");
    write(work, "deploy", key);
    const next = await points.take(folder());
    const objects = git(env, work, "cat-file", "--batch-all-objects", "--batch-check");
    expect.soft(objects).not.toContain(git(env, work, "hash-object", "deploy").trim());
    expect(files(next)).not.toContain("deploy");
    expect(await back(first)).toEqual([]);
    expect(text("deploy")).toBe(key);
  });

  test("a tracked key already present at the first point", async () => {
    write(work, "deploy", key);
    commitAll(env, work);
    expect(files(await points.take(folder()))).not.toContain("deploy");
  });

  test("those that hold a secret, also when they are committed", async () => {
    write(work, "server.pem", "one\n");
    write(work, "a.txt", "one\n");
    commitAll(env, work);
    write(work, ".env", "TOKEN=one\n");
    write(work, "deploy", key);
    const tree = await points.take(folder());
    expect(files(tree)).toEqual(["a.txt"]);
    write(work, ".env", "TOKEN=two\n");
    write(work, "server.pem", "two\n");
    write(work, "later/id_ed25519", key);
    write(work, "a.txt", "two\n");
    expect(await back(tree)).toEqual(["a.txt"]);
    expect([text(".env"), text("server.pem"), text("deploy"), text("later/id_ed25519")]).toEqual([
      "TOKEN=two\n",
      "two\n",
      key,
      key,
    ]);
    const objects = git(env, work, "cat-file", "--batch-all-objects", "--batch-check");
    for (const secret of [".env", "deploy"])
      expect(objects).not.toContain(git(env, work, "hash-object", secret).trim());
  });

  test("those that Git ignores, also when they were not ignored before", async () => {
    write(work, "tracked.log", "one\n");
    commitAll(env, work);
    write(work, "missing.log", "one\n");
    write(work, "unchanged.log", "one\n");
    write(work, "out.log", "one\n");
    const tree = await points.take(folder());
    rmSync(at("missing.log"));
    write(work, "tracked.log", "two\n");
    write(work, ".gitignore", "*.log\n");
    write(work, "out.log", "ignored\n");
    write(work, "other.log", "ignored\n");
    expect(files(await points.take(folder()))).toEqual([".gitignore", "tracked.log"]);
    await back(tree);
    expect([text("tracked.log"), text("missing.log")]).toEqual(["one\n", undefined]);
    expect([text("out.log"), text("other.log"), text(".gitignore")]).toEqual([
      "ignored\n",
      "ignored\n",
      undefined,
    ]);
  });

  test("a force-added file comes back after Git ignored it", async () => {
    write(work, "out.log", "old\n");
    await points.take(folder());
    write(work, ".gitignore", "*.log\n");
    expect(files(await points.take(folder()))).toEqual([".gitignore"]);
    git(env, work, "add", "-f", "out.log");
    write(work, "out.log", "mine\n");
    const tree = await points.take(folder());
    write(work, "out.log", "agent\n");
    await back(tree);
    expect(text("out.log")).toBe("mine\n");
  });

  test("new ones over 50 MB", async () => {
    write(work, "a.txt", "one\n");
    write(work, "film");
    truncateSync(at("film"), 50 * 1024 * 1024 + 1);
    const tree = await points.take(folder());
    expect(files(tree)).toEqual(["a.txt"]);
    await back(tree);
    expect(lstatSync(at("film")).size).toBe(50 * 1024 * 1024 + 1);
  });
});

describe("a folder that the person did not trust", () => {
  test("runs no hook, no fsmonitor and no filter, and leaves filtered files as they are", async () => {
    const hook = marker("hook");
    const monitor = marker("monitor");
    const filter = marker("filter");
    write(work, "a.txt", "one\n");
    write(work, "big.bin", "one\n");
    write(work, ".gitattributes", "*.bin filter=mark\n");
    commitAll(env, work);
    const hooks = join(root, "hooks");
    for (const name of ["post-index-change", "post-checkout", "reference-transaction"]) {
      write(hooks, name, readFileSync(hook.program));
      chmodSync(join(hooks, name), 0o755);
    }
    git(env, work, "config", "core.hooksPath", hooks);
    git(env, work, "config", "core.fsmonitor", monitor.program);
    git(env, work, "config", "filter.mark.clean", filter.program);
    git(env, work, "config", "filter.mark.smudge", filter.program);
    git(env, work, "config", "filter.mark.required", "true");

    const run = async (where: Folder) => {
      write(work, "a.txt", "one\n");
      write(work, "big.bin", "first\n");
      const tree = await points.take(where);
      write(work, "a.txt", "two\n");
      write(work, "big.bin", "second\n");
      const paths = await back(tree, where);
      await points.hold(where, "s", new Map([["1-before", tree]]));
      return paths;
    };
    expect(await run(folder(false))).toEqual(["a.txt"]);
    expect([text("a.txt"), text("big.bin")]).toEqual(["one\n", "second\n"]);
    expect([hook.ran(), monitor.ran(), filter.ran()]).toEqual([false, false, false]);

    expect(await run(folder())).toEqual(["a.txt", "big.bin"]);
    expect(text("big.bin")).toBe("first\n");
    expect([hook.ran(), monitor.ran(), filter.ran()]).toEqual([false, false, true]);
  });
});

describe("files that changed their kind", () => {
  test("a link that leads out of the folder comes and goes, and nothing behind it changes", async () => {
    const outside = join(root, "outside");
    write(outside, "file", "outside\n");
    write(work, "place/file", "inside\n");
    write(work, "place/private.log", "private\n");
    const folders = await points.take(folder());
    rmSync(at("place"), { recursive: true });
    symlinkSync(outside, at("place"));
    write(work, ".git/info/exclude", "*.log\n");
    const link = await points.take(folder());

    await back(folders);
    expect(lstatSync(at("place")).isDirectory()).toBe(true);
    expect(text("place/file")).toBe("inside\n");
    expect(text("place/private.log")).toBeUndefined();
    expect(readFileSync(join(outside, "file"), "utf8")).toBe("outside\n");
    await back(link);
    expect(readlinkSync(at("place"))).toBe(outside);
    expect(readdirSync(outside)).toEqual(["file"]);
    expect(readFileSync(join(outside, "file"), "utf8")).toBe("outside\n");
  });

  test("an ignored link stays, and nothing is written behind it", async () => {
    const outside = join(root, "outside");
    mkdirSync(outside);
    write(work, "place/file", "inside\n");
    const tree = await points.take(folder());
    rmSync(at("place"), { recursive: true });
    symlinkSync(outside, at("place"));
    write(work, ".git/info/exclude", "place\n");
    await back(tree);
    expect(readlinkSync(at("place"))).toBe(outside);
    expect(readdirSync(outside)).toEqual([]);
  });

  test("a file that became a folder, and one that became a program", async () => {
    write(work, "thing", "file\n");
    write(work, "run.sh", "echo\n");
    const tree = await points.take(folder());
    rmSync(at("thing"));
    write(work, "thing/inside", "folder\n");
    chmodSync(at("run.sh"), 0o755);
    const later = await points.take(folder());
    await back(tree);
    expect(text("thing")).toBe("file\n");
    expect(lstatSync(at("run.sh")).mode & 0o111).toBe(0);
    await back(later);
    expect(text("thing/inside")).toBe("folder\n");
  });

  test("a name that changed only its case", async () => {
    write(work, "Readme.md", "one\n");
    commitAll(env, work);
    const tree = await points.take(folder());
    renameSync(at("Readme.md"), at("README.md"));
    await back(tree);
    expect(readdirSync(work).filter((name) => /readme/i.test(name))).toEqual(["Readme.md"]);
  });
});

test("a submodule and what is in it stay as they are", async () => {
  const source = join(root, "source");
  initRepository(env, source);
  write(source, "lib.txt", "one\n");
  commitAll(env, source);
  git(env, work, "-c", "protocol.file.allow=always", "submodule", "add", "-q", source, "lib");
  write(work, "a.txt", "one\n");
  commitAll(env, work);
  const tree = await points.take(folder());
  write(work, "lib/lib.txt", "two\n");
  commitAll(env, at("lib"));
  write(work, "a.txt", "two\n");
  expect(await back(tree)).toEqual(["a.txt"]);
  expect(text("lib/lib.txt")).toBe("two\n");
});

describe("what other uses of Git see", () => {
  const inObjects = (path: string) =>
    git(env, work, "cat-file", "--batch-check", "--batch-all-objects").includes(
      git(env, work, "hash-object", path).trim(),
    );

  test("no commit in the log, and nothing in a push or a fetch, except with --mirror", async () => {
    const remote = join(root, "remote.git");
    git(env, root, "init", "-q", "--bare", remote);
    write(work, "a.txt", "one\n");
    commitAll(env, work);
    git(env, work, "remote", "add", "origin", remote);
    write(work, "a.txt", "two\n");
    await points.hold(folder(), "s", new Map([["1-before", await points.take(folder())]]));
    expect(git(env, work, "log", "--all", "--format=%s").trim()).toBe("commit");
    expect(git(env, work, "status", "--porcelain").trim()).toBe("M a.txt");
    git(env, work, "push", "-q", "--all", "origin");
    git(env, work, "push", "-q", "--tags", "origin");
    git(env, work, "fetch", "-q", "--prune", "origin");
    const there = () => git(env, remote, "for-each-ref", "--format=%(refname)").trim();
    expect(there()).toBe("refs/heads/main");
    expect(git(env, work, "for-each-ref", "refs/whaleshark").trim()).not.toBe("");
    git(env, work, "push", "-q", "--mirror", "origin");
    expect(there()).toContain("refs/whaleshark/points/s");
  });

  test("cleaning keeps what is held and takes what is let go of", async () => {
    write(work, "a.txt", "one\n");
    commitAll(env, work);
    write(work, "a.txt", "held\n");
    const tree = await points.take(folder());
    await points.hold(folder(), "s", new Map([["1-before", tree]]));
    write(work, "a.txt", "two\n");
    git(env, work, "gc", "-q", "--prune=now");
    await back(tree);
    expect(text("a.txt")).toBe("held\n");
    await points.hold(folder(), "s", new Map());
    git(env, work, "gc", "-q", "--prune=now");
    expect(inObjects("a.txt")).toBe(false);
  });

  test("files that Git cleaned are kept anew", async () => {
    write(work, "a.txt", "one\n");
    const tree = await points.take(folder());
    git(env, work, "gc", "-q", "--prune=now");
    expect(inObjects("a.txt")).toBe(false);
    await expect(points.hold(folder(), "s", new Map([["1-before", tree]]))).rejects.toThrow();
    git(env, work, "fsck");
    write(work, "b.txt", "two\n");
    const again = await points.take(folder());
    expect(files(again)).toEqual(["a.txt", "b.txt"]);
    expect(inObjects("a.txt")).toBe(true);
  });

  test.each(["once", "twice", "before mktree", "before updating", "unrelated"])(
    "Git cleans the holding tree %s",
    async (when) => {
      write(work, "a.txt", "one");
      const held = new Map([["1-before", await points.take(folder())]]);
      const run = gitRunner({ environment: () => Promise.resolve(env), clock: systemSessionClock });
      let attempts = 0;
      let removals = 0;
      const keeper = new FilePoints({
        clock: systemSessionClock,
        dataDir: root,
        git: async (command) => {
          const { args } = command;
          if (args.includes("mktree")) {
            attempts++;
            if (when === "before mktree" && attempts === 1) git(env, work, "prune", "--expire=now");
          }
          if (args.includes("update-ref")) {
            if (args.includes("-d")) removals++;
            else if (when === "unrelated")
              return { code: 1, stdout: Buffer.alloc(0), stderr: "ref locked", cut: false };
            else if (when === "before updating" && attempts === 1) {
              const id = args.at(-1)!;
              rmSync(at(join(".git", "objects", id.slice(0, 2), id.slice(2))));
            }
          }
          if (
            args.includes("cat-file") &&
            (when === "twice" || (when === "once" && attempts === 1))
          )
            return { code: 0, stdout: Buffer.from("missing\n"), stderr: "", cut: false };
          return run(command);
        },
      });
      const result = keeper.hold(folder(), "s", held);
      if (when === "twice")
        await expect(result).rejects.toThrow("Git cleaned the files while they were kept.");
      else if (when === "before mktree")
        await expect(result).rejects.toThrow("Git could not mktree");
      else if (when === "unrelated") await expect(result).rejects.toThrow("ref locked");
      else await result;
      expect(attempts).toBe(when === "unrelated" ? 1 : 2);
      expect(removals).toBe(when === "twice" ? 2 : when === "once" ? 1 : 0);
      expect(git(env, work, "for-each-ref", "refs/whaleshark").trim() !== "").toBe(
        when === "once" || when === "before updating",
      );
    },
  );

  test("cleaning while files are kept leaves each point whole", async () => {
    for (let count = 0; count < 200; count++) write(work, `many/${count}.txt`, `${count}\n`);
    commitAll(env, work);
    const child = spawn("sh", ["-c", "for i in 1 2 3 4 5 6 7 8; do git gc -q; done"], {
      cwd: work,
      env,
      stdio: "ignore",
    });
    const ended = new Promise((resolve) => child.once("exit", resolve));
    const held = new Map<string, string>();
    for (let turn = 0; child.exitCode === null && turn < 200; turn++) {
      for (let count = 0; count < 20; count++)
        write(work, `many/${count}.txt`, `${turn}-${count}\n`);
      const tree = await points.take(folder());
      await points.hold(folder(), "s", held.set(`${turn}-before`, tree));
      await new Promise((resolve) => setImmediate(resolve));
    }
    await ended;
    expect(held.size).toBeGreaterThan(0);
    expect(() => git(env, work, "fsck", "--no-dangling")).not.toThrow();
    const last = [...held.values()].at(-1)!;
    write(work, "many/0.txt", "after\n");
    await points.take(folder());
    await back(last);
    expect(await points.take(folder())).toBe(last);
  });
});
