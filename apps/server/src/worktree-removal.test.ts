import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { write } from "./git-test-support.ts";
import { testWorktreeFiles } from "./test-worktree-files.ts";
import { WindowsRemoval, windowsOwnership } from "./worktree-removal.ts";

function hold() {
  throw Object.assign(new Error("Held"), { code: "EBUSY" });
}

function scene(limit = 5000) {
  const dir = mkdtempSync(join(tmpdir(), "removal-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const folder = join(dir, "checkout");
  const repository = join(dir, "repository");
  const record = join(repository, "worktrees", "own");
  const link = join(folder, ".git");
  write(folder, "a.txt", "unique");
  write(folder, "ignored/z.txt", "private");
  write(folder, ".git", "gitdir: " + record + "\n");
  write(record, "gitdir", link + "\n");
  write(record, "whaleshark", "own");
  write(record, "index", "staged");
  const files = testWorktreeFiles();
  let now = 0;
  const clock = {
    now: () => now,
    setTimeout: (callback: () => void, ms: number) => {
      now += ms;
      queueMicrotask(callback);
    },
    clearTimeout: vi.fn(),
  };
  const controller = new AbortController();
  const confirm = vi.fn(async () => true);
  const tree = { id: "own", folder, repository };
  const remove = async () => {
    const ownership = windowsOwnership(files, tree, "making", "whaleshark");
    const remover = new WindowsRemoval(folder, {
      clock,
      files,
      end: limit,
      signal: controller.signal,
    });
    return remover.remove(ownership, confirm);
  };
  return { dir, folder, record, link, files, remove, clock, controller, confirm };
}

test.each(["ignored/z.txt", ".git", "record"])(
  "a lasting hold on %s leaves the entire checkout and record untouched",
  async (name) => {
    const { files, folder, record, clock, remove } = scene();
    const held = name === "record" ? join(record, "whaleshark") : join(folder, name);
    files.hooks.probe = (path) => {
      if (path === held) hold();
    };
    await expect(remove()).rejects.toMatchObject({
      code: errorCode.gitFailed,
      message: expect.stringContaining(folder),
    });
    expect(clock.now()).toBe(1500);
    expect(files.removed).toEqual([]);
    expect(files.handles.size).toBe(0);
    expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("unique");
    expect(readFileSync(join(record, "index"), "utf8")).toBe("staged");
  },
);

test("an open removal probe blocks a rename into the same directory through another handle", () => {
  const { files, folder, dir } = scene();
  const probe = files.open(folder, "remove");
  const destination = files.open(folder, "inspect");
  write(dir, "incoming", "safe");
  const source = files.open(join(dir, "incoming"), "remove");
  try {
    expect(() => source.move(destination, "new")).toThrow(
      expect.objectContaining({ code: "EBUSY" }),
    );
    expect(files.removed).toEqual([]);
    probe.close();
    source.move(destination, "new");
    expect(readFileSync(join(folder, "new"), "utf8")).toBe("safe");
  } finally {
    source.close();
    destination.close();
    probe.close();
  }
});

test("a checkout handle sharing writes still blocks renames while it holds DELETE", () => {
  const { files, folder, dir } = scene();
  const checkout = files.open(folder, "checkout");
  write(dir, "incoming", "safe");
  const source = files.open(join(dir, "incoming"), "remove");
  try {
    expect(() => source.move(checkout, "new")).toThrow(expect.objectContaining({ code: "EBUSY" }));
    expect(files.removed).toEqual([]);
  } finally {
    source.close();
    checkout.close();
  }
});

test("a held checkout root restores the original Git link before retry", async () => {
  const { files, folder, link, record, remove, clock } = scene();
  const original = readFileSync(link, "utf8");
  files.hooks.remove = (path) => {
    if (path === folder) hold();
  };
  await expect(remove()).rejects.toThrow(/Close the program/);
  expect(clock.now()).toBe(1500);
  expect(files.removed).toContain(link);
  expect(readFileSync(link, "utf8")).toBe(original);
  expect(readFileSync(join(record, "gitdir"), "utf8")).toBe(link + "\n");
  expect(files.handles.size).toBe(0);
  files.hooks.remove = vi.fn();
  expect(await remove()).toBe(true);
  expect(existsSync(folder) || existsSync(record)).toBe(false);
});

test("a short sharing violation clears and children precede parents, with .git last", async () => {
  const { dir, files, folder, link, record, remove, clock } = scene();
  let attempts = 0;
  files.hooks.probe = (path) => {
    if (path === link && attempts++ < 2) hold();
  };
  expect(await remove()).toBe(true);
  expect(clock.now()).toBe(75);
  expect(files.removed).toEqual([
    join(folder, "a.txt"),
    join(folder, "ignored/z.txt"),
    join(folder, "ignored"),
    link,
    folder,
    record,
  ]);
  const recovery = readdirSync(dir).find((name) => name.startsWith("whaleshark-recovery-"))!;
  expect(readFileSync(join(dir, recovery, "files", "ignored/z.txt"), "utf8")).toBe("private");
  expect(files.handles.size).toBe(0);
});

test.each([180, 5000])("all holds share one deadline within %i ms", async (limit) => {
  const { files, folder, remove, clock } = scene(limit);
  files.hooks.probe = (path) => {
    if (path === join(folder, "a.txt") && clock.now() < 100) hold();
    if (path.endsWith("z.txt")) hold();
  };
  await expect(remove()).rejects.toThrow(/Close the program/);
  expect(clock.now()).toBe(Math.min(limit, 1500));
  expect(files.removed).toEqual([]);
});

test("cancellation during a hold stops preflight", async () => {
  const { files, controller, remove } = scene();
  files.hooks.probe = () => {
    queueMicrotask(() => controller.abort(new Error("cancelled")));
    hold();
  };
  await expect(remove()).rejects.toThrow("cancelled");
  expect(files.removed).toEqual([]);
});

test("junctions and symbolic links are moved as leaves", async () => {
  const { dir, files, folder, remove } = scene();
  const outside = join(dir, "outside");
  write(outside, "only", "safe");
  symlinkSync(outside, join(folder, "junction"), "junction");
  symlinkSync(join(outside, "only"), join(folder, "link"), "file");
  expect(await remove()).toBe(true);
  expect(files.opened.some((path) => path.endsWith("only"))).toBe(false);
  expect(readFileSync(join(outside, "only"), "utf8")).toBe("safe");
});

test("an unknown reparse point blocks the entire removal", async () => {
  const { folder, files, remove } = scene();
  files.hooks.unknown.add(join(folder, "ignored"));
  await expect(remove()).rejects.toThrow(/Could not finish/);
  expect(files.removed).toEqual([]);
});

test.each(["checkout", "ignored"])(
  "replacing %s during verification leaves the replacement alone",
  async (name) => {
    const { dir, folder, files, remove, confirm } = scene();
    const path = name === "ignored" ? join(folder, name) : folder;
    confirm.mockImplementationOnce(async () => {
      renameSync(path, join(dir, "old"));
      mkdirSync(path);
      write(path, "new", "safe");
      return true;
    });
    await expect(remove()).rejects.toThrow(/Could not finish/);
    expect(files.removed).toEqual([]);
    expect(readFileSync(join(path, "new"), "utf8")).toBe("safe");
  },
);

test("a late failure stops before unlinking and another attempt finishes", async () => {
  const { files, folder, link, record, remove } = scene();
  files.hooks.remove = (path) => {
    if (path.endsWith("z.txt")) hold();
  };
  await expect(remove()).rejects.toThrow(/Close the program/);
  expect(files.removed).toEqual([join(folder, "a.txt")]);
  expect(existsSync(link) && existsSync(record)).toBe(true);
  files.hooks.remove = vi.fn();
  expect(await remove()).toBe(true);
  expect(existsSync(folder) || existsSync(record)).toBe(false);
});

test("a new file as the root is being removed leaves the link and record in place", async () => {
  const { files, folder, link, record, remove } = scene();
  files.hooks.remove = (path) => {
    if (path === folder) write(folder, "new", "safe");
  };
  await expect(remove()).rejects.toThrow(/Could not finish/);
  expect(existsSync(link) && existsSync(record)).toBe(true);
  expect(readFileSync(join(folder, "new"), "utf8")).toBe("safe");
});

test("a replacement checkout cannot receive the Git link during restoration", async () => {
  const { dir, files, folder, link, record, remove } = scene();
  const original = readFileSync(link, "utf8");
  const open = files.open.bind(files);
  files.hooks.remove = (path) => {
    if (path !== folder) return;
    vi.spyOn(files, "open").mockImplementationOnce((name, access) => {
      renameSync(folder, join(dir, "old"));
      write(folder, "replacement", "safe");
      return open(name, access);
    });
    throw new Error("Cannot remove checkout");
  };
  await expect(remove()).rejects.toThrow(/Could not finish/);
  expect(readFileSync(join(folder, "replacement"), "utf8")).toBe("safe");
  expect(existsSync(link)).toBe(false);
  expect(readFileSync(join(record, "gitdir"), "utf8")).toBe(link + "\n");
  const recovery = readdirSync(dir).find((name) => name.startsWith("whaleshark-recovery-"))!;
  expect(readFileSync(join(dir, recovery, "git-link"), "utf8")).toBe(original);
  expect(files.handles.size).toBe(0);
});

test("a directory exchanged for a junction after enumeration cannot redirect a child open", async () => {
  const { dir, folder, files, remove } = scene();
  const outside = join(dir, "outside");
  const ignored = join(folder, "ignored");
  write(outside, "z.txt", "safe");
  files.hooks.listing = (path) => {
    if (path !== ignored) return;
    renameSync(ignored, join(dir, "old"));
    symlinkSync(outside, ignored, "junction");
  };
  await expect(remove()).rejects.toThrow(/Could not finish/);
  expect(files.opened).not.toContain(join(ignored, "z.txt"));
  expect(files.removed).toEqual([]);
  expect(readFileSync(join(outside, "z.txt"), "utf8")).toBe("safe");
});

test("a record that becomes busy after the checkout is gone is retried on its own", async () => {
  const { files, folder, record, remove } = scene();
  files.hooks.remove = (path) => {
    if (path === record) hold();
  };
  await expect(remove()).rejects.toThrow(/Close the program/);
  expect(existsSync(folder)).toBe(false);
  expect(existsSync(join(record, "gitdir"))).toBe(true);
  files.hooks.remove = vi.fn();
  expect(await remove()).toBe(true);
  expect(existsSync(record)).toBe(false);
});
