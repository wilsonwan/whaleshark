import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lutimesSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { exitCode } from "../exit.ts";
import { install, programDir, status, uninstall, unitPath } from "../service.ts";
import { temporaryFolder } from "../test-support.ts";
import { unitText } from "../unit.ts";
import { findRunningBundle, installBundle, type RunningBundle } from "./install.ts";
import { makeBundle, setUpFakeService, type FakeService } from "./test-bundle.ts";

const unit = "whaleshark-server.service";
let root: string;
let removeRoot: () => Promise<void>;
let fake: FakeService;
let sources = 0;

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
  fake = setUpFakeService(root);
  fake.answer("loginctl", "show-user", 0, "yes");
});

afterEach(async () => {
  await removeRoot();
});

function bundle(version = "0.0.1", files?: Record<string, string>): RunningBundle {
  sources++;
  return makeBundle(join(root, "bundles", String(sources)), { version, files });
}

function program(): string {
  return programDir(fake.context);
}

function installed(version: string): string {
  return join(program(), version);
}

function target(): string {
  return readlinkSync(join(program(), "current"));
}

function markRunning(): void {
  fake.answer("systemctl", "is-active", 0, "active");
}

function restarted(): boolean {
  return fake.takeCalls().includes(`systemctl --user restart ${unit}`);
}

function listing(path: string): string[] {
  return readdirSync(path, { recursive: true }).map(String).sort();
}

function mode(path: string): number {
  return statSync(path).mode & 0o777;
}

function mustInstall(source: RunningBundle): void {
  expect(installBundle(fake.context, source)).toBe(0);
  expect(fake.err).toEqual([]);
}

describe("programDir", () => {
  test("follows an absolute XDG_DATA_HOME and otherwise the home folder", () => {
    const { context } = fake;
    expect(programDir(context)).toBe(join(root, "share", "whaleshark", "server"));
    context.env.XDG_DATA_HOME = "relative/share";
    expect(programDir(context)).toBe(join(root, "home", ".local", "share", "whaleshark", "server"));
    context.env.XDG_DATA_HOME = "";
    expect(programDir(context)).toBe(join(root, "home", ".local", "share", "whaleshark", "server"));
    delete context.env.XDG_DATA_HOME;
    expect(programDir(context)).toBe(join(root, "home", ".local", "share", "whaleshark", "server"));
  });
});

describe("a first install", () => {
  test("copies the bundle, links current and writes the unit through current", () => {
    const source = bundle();
    mustInstall(source);
    const current = join(program(), "current");
    expect(target()).toBe("0.0.1");
    expect(mode(program())).toBe(0o700);
    expect(readFileSync(unitPath(fake.context), "utf8")).toBe(
      unitText({
        nodePath: join(current, "node"),
        entryPath: join(current, "lib", "main.js"),
      }),
    );
    const execStart = readFileSync(unitPath(fake.context), "utf8")
      .split("\n")
      .find((line) => line.startsWith("ExecStart="));
    expect(execStart).toContain(`"${current}/node"`);
    expect(execStart).toContain(`"${current}/lib/main.js"`);
    expect(execStart).not.toContain(installed("0.0.1"));
    expect(fake.takeCalls()).toContain(`systemctl --user start ${unit}`);
    expect(fake.out.slice(0, 4)).toEqual([
      "Server version: 0.0.1",
      `Program folder: ${program()}`,
      "Copied: yes",
      "Service: started",
    ]);
    expect(fake.out).toContain(`Wrote the unit to ${unitPath(fake.context)}`);
  });

  test("gives the copy its own modes and copies bundle.json", () => {
    const source = bundle();
    mustInstall(source);
    const copy = installed("0.0.1");
    expect(mode(copy)).toBe(0o755);
    expect(mode(join(copy, "lib"))).toBe(0o755);
    expect(mode(join(copy, "node_modules", "dependency"))).toBe(0o755);
    expect(mode(join(copy, "node"))).toBe(0o755);
    expect(mode(join(copy, "lib", "main.js"))).toBe(0o644);
    expect(mode(join(copy, "package.json"))).toBe(0o644);
    expect(mode(join(copy, "bundle.json"))).toBe(0o644);
    expect(readFileSync(join(copy, "bundle.json"), "utf8")).toBe(
      readFileSync(join(source.dir, "bundle.json"), "utf8"),
    );
    expect(listing(copy)).toEqual(listing(source.dir));
  });

  test("leaves no unfinished copy behind and reads a bundle that cannot be written to", () => {
    const source = bundle();
    const folders = [source.dir, join(source.dir, "lib")];
    for (const folder of folders) chmodSync(folder, 0o555);
    try {
      mustInstall(source);
    } finally {
      for (const folder of folders) chmodSync(folder, 0o755);
    }
    expect(readdirSync(program()).sort()).toEqual(["0.0.1", "current"]);
  });
});

describe("installing again", () => {
  test("the same bundle changes nothing and does not restart a running server", () => {
    const source = bundle();
    mustInstall(source);
    markRunning();
    fake.takeCalls();
    const inode = statSync(installed("0.0.1")).ino;
    const unitBefore = statSync(unitPath(fake.context)).mtimeMs;
    fake.out.length = 0;
    mustInstall(source);
    const calls = fake.takeCalls();
    expect(calls).not.toContain(`systemctl --user restart ${unit}`);
    expect(statSync(installed("0.0.1")).ino).toBe(inode);
    expect(statSync(unitPath(fake.context)).mtimeMs).toBe(unitBefore);
    expect(fake.out.slice(0, 4)).toEqual([
      "Server version: 0.0.1",
      `Program folder: ${program()}`,
      "Copied: no, this version was already installed",
      "Service: left running",
    ]);
  });

  test("a newer version is copied, becomes current and restarts the server", () => {
    mustInstall(bundle("0.0.1"));
    markRunning();
    fake.takeCalls();
    mustInstall(bundle("0.0.2"));
    expect(restarted()).toBe(true);
    expect(target()).toBe("0.0.2");
    expect(readdirSync(program()).sort()).toEqual(["0.0.1", "0.0.2", "current"]);
    expect(fake.out).toContain("Service: restarted");
  });

  test("a third version removes the oldest and keeps the previous one", () => {
    mustInstall(bundle("0.0.1"));
    mustInstall(bundle("0.0.2"));
    fake.out.length = 0;
    mustInstall(bundle("0.0.3"));
    expect(readdirSync(program()).sort()).toEqual(["0.0.2", "0.0.3", "current"]);
    expect(fake.out).toContain("Removed old folders: 1");
  });

  test("the same version again keeps the previous version", () => {
    mustInstall(bundle("0.0.1"));
    const second = bundle("0.0.2");
    mustInstall(second);
    mustInstall(second);
    expect(readdirSync(program()).sort()).toEqual(["0.0.1", "0.0.2", "current"]);
  });

  test("the same version with another build is copied and restarts the server", () => {
    mustInstall(bundle("0.0.1+a"));
    markRunning();
    fake.takeCalls();
    mustInstall(bundle("0.0.1+b"));
    expect(restarted()).toBe(true);
    expect(target()).toBe("0.0.1+b");
    expect(readdirSync(program()).sort()).toEqual(["0.0.1+a", "0.0.1+b", "current"]);
  });

  test("an older version is refused with code 8 and nothing changes", () => {
    mustInstall(bundle("0.0.2"));
    const before = listing(program());
    const unitBefore = readFileSync(unitPath(fake.context), "utf8");
    fake.takeCalls();
    expect(installBundle(fake.context, bundle("0.0.1"))).toBe(exitCode.older);
    expect(fake.err).toEqual(["This would replace server 0.0.2 with the older 0.0.1."]);
    expect(listing(program())).toEqual(before);
    expect(target()).toBe("0.0.2");
    expect(readFileSync(unitPath(fake.context), "utf8")).toBe(unitBefore);
    expect(fake.takeCalls()).toEqual(["systemctl --user show --property=Version"]);
  });

  test("a version that is already installed but not current becomes current and restarts the server", () => {
    const first = bundle("0.0.1+a");
    mustInstall(first);
    mustInstall(bundle("0.0.1+b"));
    markRunning();
    fake.takeCalls();
    fake.out.length = 0;
    mustInstall(first);
    expect(fake.out).toContain("Copied: no, this version was already installed");
    expect(target()).toBe("0.0.1+a");
    expect(restarted()).toBe(true);
  });

  test("a version with the same precedence is not older", () => {
    mustInstall(bundle("0.0.1+b"));
    expect(installBundle(fake.context, bundle("0.0.1+a"))).toBe(0);
    expect(target()).toBe("0.0.1+a");
  });

  test("a pre-release is older than its release", () => {
    mustInstall(bundle("0.0.1"));
    expect(installBundle(fake.context, bundle("0.0.1-rc.1"))).toBe(exitCode.older);
  });

  test("a start that fails removes nothing", () => {
    mustInstall(bundle("0.0.1"));
    mustInstall(bundle("0.0.2"));
    fake.answer("systemctl", "start", 1, "boom");
    fake.err.length = 0;
    expect(installBundle(fake.context, bundle("0.0.3"))).toBe(1);
    expect(fake.err.join("\n")).toMatch(/systemctl --user start .* failed: boom/);
    expect(readdirSync(program()).sort()).toEqual([
      ".restart-pending",
      "0.0.1",
      "0.0.2",
      "0.0.3",
      "current",
    ]);
  });

  test("a checkout's unit is replaced and the running server restarts on the bundle", () => {
    expect(install(fake.context)).toBe(0);
    markRunning();
    fake.takeCalls();
    mustInstall(bundle());
    expect(restarted()).toBe(true);
    expect(readFileSync(unitPath(fake.context), "utf8")).toContain(`${program()}/current/node`);
  });
});

describe("a restart that did not happen", () => {
  const marker = () => join(program(), ".restart-pending");

  test("a failed restart is made by the next install of the same bundle", () => {
    markRunning();
    mustInstall(bundle("0.0.1"));
    fake.answer("systemctl", "restart", 1, "restart failed");
    expect(installBundle(fake.context, bundle("0.0.2"))).toBe(1);
    expect(target()).toBe("0.0.2");
    expect(existsSync(marker())).toBe(true);

    fake.answer("systemctl", "restart", 0);
    fake.takeCalls();
    fake.err.length = 0;
    fake.out.length = 0;
    mustInstall(bundle("0.0.2"));
    expect(restarted()).toBe(true);
    expect(fake.out).toContain("Service: restarted");
    expect(existsSync(marker())).toBe(false);

    fake.out.length = 0;
    mustInstall(bundle("0.0.2"));
    expect(restarted()).toBe(false);
    expect(fake.out).toContain("Service: left running");
  });

  test("an install stopped after current moved restarts the server the next time", () => {
    markRunning();
    mustInstall(bundle("0.0.1"));
    mustInstall(bundle("0.0.2"));
    writeFileSync(marker(), "");
    fake.takeCalls();
    mustInstall(bundle("0.0.2"));
    expect(restarted()).toBe(true);
    expect(existsSync(marker())).toBe(false);
  });
});

describe("a bundle or a copy that fails its check", () => {
  test("a changed file in the source is refused with code 4 before anything is made", () => {
    const source = bundle();
    writeFileSync(join(source.dir, "lib", "main.js"), "changed\n");
    expect(installBundle(fake.context, source)).toBe(exitCode.unusable);
    expect(fake.err.join("\n")).toMatch(/lib\/main\.js/);
    expect(existsSync(program())).toBe(false);
    expect(existsSync(unitPath(fake.context))).toBe(false);
    expect(fake.takeCalls()).toEqual([]);
  });

  test("a file in the source that the manifest does not list is refused", () => {
    const source = bundle();
    writeFileSync(join(source.dir, "extra.js"), "x\n");
    expect(installBundle(fake.context, source)).toBe(exitCode.unusable);
    expect(fake.err.join("\n")).toMatch(/extra\.js/);
    expect(existsSync(program())).toBe(false);
  });

  test("a bundle.json that changed after it was read fails the check of the copy", () => {
    const source = bundle();
    const stale = { ...source, manifest: { ...source.manifest, node: "26.0.0" } };
    expect(installBundle(fake.context, stale)).toBe(exitCode.unusable);
    expect(fake.err.join("\n")).toMatch(/failed its check: bundle\.json differs/);
    expect(readdirSync(program())).toEqual([]);
    expect(existsSync(unitPath(fake.context))).toBe(false);
  });

  test("a damaged installed version is replaced and the running server restarts", () => {
    const source = bundle();
    mustInstall(source);
    const copy = installed("0.0.1");
    writeFileSync(join(copy, "lib", "main.js"), "damaged\n");
    markRunning();
    fake.takeCalls();
    fake.out.length = 0;
    mustInstall(source);
    expect(readFileSync(join(copy, "lib", "main.js"), "utf8")).toBe(
      readFileSync(join(source.dir, "lib", "main.js"), "utf8"),
    );
    expect(fake.out).toContain("Copied: yes");
    expect(restarted()).toBe(true);
    expect(readdirSync(program()).sort()).toEqual(["0.0.1", "current"]);
  });

  test.each([
    ["a file the manifest does not list", (copy: string) => writeFileSync(join(copy, "x"), "x")],
    [
      "a file with a changed size",
      (copy: string) => writeFileSync(join(copy, "package.json"), "{}"),
    ],
  ])("an installed version with %s is replaced", (_, damage) => {
    const source = bundle();
    mustInstall(source);
    damage(installed("0.0.1"));
    fake.out.length = 0;
    mustInstall(source);
    expect(fake.out).toContain("Copied: yes");
    expect(listing(installed("0.0.1"))).toEqual(listing(source.dir));
  });

  test("an installed version whose bundle.json differs from the bundle's is replaced", () => {
    const first = bundle("0.0.1+a");
    mustInstall(first);
    mustInstall(bundle("0.0.1+b"));
    const path = join(installed("0.0.1+a"), "bundle.json");
    writeFileSync(path, JSON.stringify({ ...first.manifest, node: "1.0.0" }));
    fake.out.length = 0;
    mustInstall(first);
    expect(fake.out).toContain("Copied: yes");
    expect(readFileSync(path, "utf8")).toBe(readFileSync(join(first.dir, "bundle.json"), "utf8"));
  });

  test("replacing a damaged version does not follow a link planted inside it", () => {
    const source = bundle();
    mustInstall(source);
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep");
    symlinkSync(outside, join(installed("0.0.1"), "lib", "escape"));
    mustInstall(source);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep");
    expect(existsSync(join(installed("0.0.1"), "lib", "escape"))).toBe(false);
  });

  test.each([
    ["a symbolic link", (path: string, outside: string) => symlinkSync(outside, path)],
    ["a file", (path: string) => writeFileSync(path, "x")],
  ])("a version folder that is %s is refused and left alone", (_, plant) => {
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep");
    mkdirSync(program(), { recursive: true, mode: 0o700 });
    plant(installed("0.0.1"), outside);
    expect(installBundle(fake.context, bundle())).toBe(exitCode.unusable);
    expect(fake.err.join("\n")).toContain(installed("0.0.1"));
    expect(readdirSync(outside)).toEqual(["keep.txt"]);
    expect(readdirSync(program())).toEqual(["0.0.1"]);
    expect(existsSync(unitPath(fake.context))).toBe(false);
  });
});

describe("a current whose folder is missing", () => {
  test("the same bundle installs again over it", () => {
    markRunning();
    mustInstall(bundle("0.0.1"));
    rmSync(installed("0.0.1"), { recursive: true });
    fake.takeCalls();
    mustInstall(bundle("0.0.1"));
    expect(target()).toBe("0.0.1");
    expect(existsSync(join(installed("0.0.1"), "node"))).toBe(true);
    expect(restarted()).toBe(true);
  });

  test("another bundle is refused with code 4", () => {
    mustInstall(bundle("0.0.1"));
    rmSync(installed("0.0.1"), { recursive: true });
    expect(installBundle(fake.context, bundle("0.0.2"))).toBe(exitCode.unusable);
    expect(fake.err.join("\n")).toContain("which is not a folder");
  });
});

describe("folders that are not old copies", () => {
  test("an unfinished copy is removed only when it is over an hour old", () => {
    mustInstall(bundle("0.0.1"));
    const fresh = join(program(), ".0.0.2.aaaa.partial");
    const stale = join(program(), ".0.0.2.bbbb.partial");
    for (const folder of [fresh, stale]) {
      mkdirSync(folder);
      writeFileSync(join(folder, "file"), "x");
    }
    const now = Date.now() / 1000;
    utimesSync(fresh, now - 30 * 60, now - 30 * 60);
    utimesSync(stale, now - 2 * 3600, now - 2 * 3600);
    fake.out.length = 0;
    mustInstall(bundle("0.0.1"));
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(fake.out).toContain("Removed old folders: 1");
  });

  test("a link left by an unfinished swap is removed only when it is over an hour old", () => {
    mustInstall(bundle("0.0.1"));
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep");
    const old = join(program(), ".current.0123456789ab.link");
    const fresh = join(program(), ".current.ba9876543210.link");
    symlinkSync(outside, old);
    symlinkSync(outside, fresh);
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    lutimesSync(old, twoHoursAgo, twoHoursAgo);
    mustInstall(bundle("0.0.1"));
    expect(existsSync(old)).toBe(false);
    expect(readlinkSync(fresh)).toBe(outside);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep");
  });

  test("an installed version whose node is not executable is copied again", () => {
    mustInstall(bundle("0.0.1"));
    chmodSync(join(installed("0.0.1"), "node"), 0o644);
    fake.out.length = 0;
    mustInstall(bundle("0.0.1"));
    expect(fake.out).toContain("Copied: yes");
    expect(mode(join(installed("0.0.1"), "node"))).toBe(0o755);
  });

  test("a current that cannot be swapped is refused with code 4 and a plain message", () => {
    if (process.getuid?.() === 0) return;
    mustInstall(bundle("0.0.1"));
    chmodSync(program(), 0o500);
    try {
      expect(installBundle(fake.context, bundle("0.0.1"))).toBe(exitCode.unusable);
      expect(fake.err).toEqual([
        `Cannot point ${join(program(), "current")} at 0.0.1: permission denied (EACCES)`,
      ]);
    } finally {
      chmodSync(program(), 0o700);
    }
  });

  test("only real folders are removed: never a link or a file, never what a link points at", () => {
    mustInstall(bundle("0.0.1"));
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep");
    const old = Date.now() / 1000 - 3 * 3600;
    const plants = [
      ["0.0.0", "link"],
      [".stale.partial", "link"],
      ["0.0.0-file", "file"],
      [".stale-file.partial", "file"],
      ["notes", "folder"],
      ["0.0.0.extra", "folder"],
      ["0.0.0-old", "folder"],
    ] as const;
    for (const [name, kind] of plants) {
      const path = join(program(), name);
      if (kind === "link") symlinkSync(outside, path);
      else if (kind === "file") writeFileSync(path, "x");
      else mkdirSync(path);
    }
    for (const [name] of plants) {
      utimesSync(join(program(), name), old, old);
    }
    const before = listing(program());
    mustInstall(bundle("0.0.2"));
    mustInstall(bundle("0.0.3"));
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep");
    const after = new Set(listing(program()));
    for (const [name] of plants) {
      expect(after.has(name)).toBe(name === "0.0.0-old" ? false : true);
    }
    expect(before).toContain("0.0.0");
  });

  test("removing an old version does not follow a link planted inside it", () => {
    mustInstall(bundle("0.0.1"));
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep");
    symlinkSync(outside, join(installed("0.0.1"), "lib", "escape"));
    mustInstall(bundle("0.0.2"));
    mustInstall(bundle("0.0.3"));
    expect(existsSync(installed("0.0.1"))).toBe(false);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep");
  });

  test("a folder that cannot be removed gives a warning and the install still succeeds", () => {
    if (process.getuid?.() === 0) return;
    mustInstall(bundle("0.0.1"));
    mustInstall(bundle("0.0.2"));
    const locked = join(installed("0.0.1"), "lib");
    chmodSync(locked, 0o500);
    try {
      expect(installBundle(fake.context, bundle("0.0.3"))).toBe(0);
      expect(fake.err.join("\n")).toContain(
        `Cannot remove ${installed("0.0.1")}: permission denied (EACCES)`,
      );
      expect(target()).toBe("0.0.3");
    } finally {
      chmodSync(locked, 0o755);
    }
  });
});

describe("a current that is not one an install made", () => {
  const valid = (dir: string) => makeBundle(dir, { version: "0.0.1" });
  const cases: [string, string, (path: string, outside: string) => void][] = [
    [
      "a folder",
      "not a symbolic link",
      (path) => {
        mkdirSync(join(path, "current"));
        writeFileSync(join(path, "current", "mine.txt"), "mine");
      },
    ],
    ["a file", "not a symbolic link", (path) => writeFileSync(join(path, "current"), "mine")],
    [
      "a link to an absolute path",
      "not a folder name",
      (path, outside) => symlinkSync(valid(join(outside, "valid")).dir, join(path, "current")),
    ],
    [
      "a link that goes up",
      "not a folder name",
      (path, outside) =>
        symlinkSync(relative(path, valid(join(outside, "valid")).dir), join(path, "current")),
    ],
    [
      "a link to a folder inside a folder",
      "not a folder name",
      (path) => {
        valid(join(path, "sub", "0.0.1"));
        symlinkSync("sub/0.0.1", join(path, "current"));
      },
    ],
    ["a link to .", "not a folder name", (path) => symlinkSync(".", join(path, "current"))],
    ["a link to ..", "not a folder name", (path) => symlinkSync("..", join(path, "current"))],
    [
      "a link to a missing folder of another version",
      "not a folder",
      (path) => symlinkSync("0.0.2", join(path, "current")),
    ],
    [
      "a link to a link",
      "not a folder",
      (path, outside) => {
        symlinkSync(valid(join(outside, "valid")).dir, join(path, "alias"));
        symlinkSync("alias", join(path, "current"));
      },
    ],
    [
      "a link to a file",
      "not a folder",
      (path) => {
        writeFileSync(join(path, "0.0.1"), "x");
        symlinkSync("0.0.1", join(path, "current"));
      },
    ],
    [
      "a link to a folder without a manifest",
      "no valid bundle",
      (path) => {
        mkdirSync(join(path, "0.0.1"));
        symlinkSync("0.0.1", join(path, "current"));
      },
    ],
    [
      "a link to a folder with an invalid manifest",
      "no valid bundle",
      (path) => {
        mkdirSync(join(path, "0.0.1"));
        writeFileSync(join(path, "0.0.1", "bundle.json"), "{}");
        symlinkSync("0.0.1", join(path, "current"));
      },
    ],
  ];

  test.each(cases)("%s is refused and nothing is deleted", (_, message, plant) => {
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep");
    mkdirSync(program(), { recursive: true, mode: 0o700 });
    writeFileSync(join(program(), "keep.txt"), "keep");
    plant(program(), outside);
    const before = listing(program());
    const outsideBefore = listing(outside);
    expect(installBundle(fake.context, bundle())).toBe(exitCode.unusable);
    expect(fake.err.join("\n")).toContain(join(program(), "current"));
    expect(fake.err.join("\n")).toContain(message);
    expect(listing(program())).toEqual(before);
    expect(listing(outside)).toEqual(outsideBefore);
    expect(existsSync(unitPath(fake.context))).toBe(false);
  });
});

describe("a program folder that is not safe", () => {
  const cases: [string, (path: string, outside: string) => void, RegExp][] = [
    ["a symbolic link", (path, outside) => symlinkSync(outside, path), /symbolic link/],
    ["a file", (path) => writeFileSync(path, "x"), /not a folder/],
    [
      "writable by its group",
      (path) => {
        mkdirSync(path);
        chmodSync(path, 0o770);
      },
      /written by others/,
    ],
    [
      "writable by everyone",
      (path) => {
        mkdirSync(path);
        chmodSync(path, 0o707);
      },
      /written by others/,
    ],
  ];

  test.each(cases)("%s is refused and nothing is deleted", (_, plant, message) => {
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep");
    mkdirSync(dirname(program()), { recursive: true });
    plant(program(), outside);
    expect(installBundle(fake.context, bundle())).toBe(exitCode.unusable);
    expect(fake.err.join("\n")).toContain(program());
    expect(fake.err.join("\n")).toMatch(message);
    expect(listing(outside)).toEqual(["keep.txt"]);
    expect(existsSync(unitPath(fake.context))).toBe(false);
    expect(fake.takeCalls()).toEqual(["systemctl --user show --property=Version"]);
  });

  test("a folder that cannot be written to is refused with code 4 and leaves no unfinished copy", () => {
    if (process.getuid?.() === 0) return;
    mkdirSync(program(), { recursive: true, mode: 0o700 });
    chmodSync(program(), 0o500);
    try {
      expect(installBundle(fake.context, bundle())).toBe(exitCode.unusable);
      expect(fake.err.join("\n")).toContain("Cannot copy the bundle into");
      expect(readdirSync(program())).toEqual([]);
    } finally {
      chmodSync(program(), 0o700);
    }
  });

  test("a program folder that cannot be created is refused with code 4", () => {
    writeFileSync(join(root, "share"), "a file where the data folder should be");
    expect(installBundle(fake.context, bundle())).toBe(exitCode.unusable);
    expect(fake.err.join("\n")).toContain("Cannot create the program folder");
  });

  test("a folder owned by someone else is refused", () => {
    mkdirSync(program(), { recursive: true, mode: 0o700 });
    fake.context.uid += 1;
    expect(installBundle(fake.context, bundle())).toBe(exitCode.unusable);
    expect(fake.err.join("\n")).toMatch(/not owned by you/);
    expect(readdirSync(program())).toEqual([]);
  });
});

describe("a machine that cannot run the unit", () => {
  test("a program folder path systemd cannot run is refused before anything is copied", () => {
    fake.context.env.XDG_DATA_HOME = join(root, 'sha"re');
    expect(installBundle(fake.context, bundle())).toBe(1);
    expect(fake.err.join("\n")).toMatch(/Cannot install the user service.*a double quote/);
    expect(existsSync(join(root, 'sha"re'))).toBe(false);
    expect(fake.takeCalls()).toEqual([]);
  });

  test("a missing user service manager is refused before anything is copied", () => {
    fake.answer("systemctl", "show", 1, "Failed to connect to bus");
    expect(installBundle(fake.context, bundle())).toBe(1);
    expect(fake.err.join("\n")).toMatch(/Cannot reach your user service manager/);
    expect(existsSync(program())).toBe(false);
  });
});

describe("the link swap", () => {
  const reader = `
    const fs = require("node:fs");
    const link = process.argv[1];
    let reads = 0;
    let misses = 0;
    process.on("SIGTERM", () => {
      process.stdout.write(JSON.stringify({ reads, misses }) + "\\n");
      process.exit(0);
    });
    function tick() {
      for (let i = 0; i < 100; i++) {
        try {
          const target = fs.readlinkSync(link);
          if (target !== "0.0.1+a" && target !== "0.0.1+b") misses++;
        } catch {
          misses++;
        }
        reads++;
      }
      if (reads === 100) process.stdout.write("started\\n");
      setImmediate(tick);
    }
    tick();
  `;

  test("current is never missing while installs move it", async () => {
    const first = bundle("0.0.1+a");
    const second = bundle("0.0.1+b");
    mustInstall(first);
    const child = spawn(process.execPath, ["-e", reader, join(program(), "current")], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    let output = "";
    let started: () => void = () => {};
    const hasStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes("started")) started();
    });
    const closed = new Promise<void>((resolve) => child.on("close", () => resolve()));
    try {
      await hasStarted;
      for (let round = 0; round < 20; round++) {
        mustInstall(round % 2 === 0 ? second : first);
        expect(target()).toBe(round % 2 === 0 ? "0.0.1+b" : "0.0.1+a");
      }
    } finally {
      child.kill("SIGTERM");
      await closed;
    }
    const report = JSON.parse(output.trim().split("\n").at(-1) ?? "") as {
      reads: number;
      misses: number;
    };
    expect(report.reads).toBeGreaterThan(0);
    expect(report.misses).toBe(0);
  });
});

describe("after an install", () => {
  test("status names the bundle and uninstall leaves the program folder", async () => {
    mustInstall(bundle("0.0.4"));
    fake.out.length = 0;
    await status(fake.context, join(root, "data"));
    expect(fake.out[1]).toBe(`Program: bundle 0.0.4 at ${program()}`);
    fake.out.length = 0;
    expect(uninstall(fake.context)).toBe(0);
    expect(existsSync(unitPath(fake.context))).toBe(false);
    expect(existsSync(installed("0.0.4"))).toBe(true);
    expect(fake.out.at(-1)).toBe(
      "The program folder, the data folder and the lingering setting are unchanged.",
    );
  });
});

describe("findRunningBundle", () => {
  function entryOf(dir: string, path = "lib/main.js"): string {
    return join(dir, path);
  }

  test("a checkout has no bundle", () => {
    const checkout = join(root, "checkout");
    mkdirSync(join(checkout, "apps", "server", "src"), { recursive: true });
    expect(findRunningBundle(join(checkout, "apps", "server", "src", "main.ts"))).toBeUndefined();
  });

  test("a bundle is found from its entry", () => {
    const source = bundle();
    expect(findRunningBundle(entryOf(source.dir))).toEqual(source);
  });

  test("a manifest that is not valid is refused with code 4, not taken for a checkout", () => {
    const source = bundle();
    writeFileSync(join(source.dir, "bundle.json"), "{}");
    expect(() => findRunningBundle(entryOf(source.dir))).toThrow(
      expect.objectContaining({
        exitCode: exitCode.unusable,
        message: expect.stringContaining("bundle.json"),
      }),
    );
  });

  test("a manifest that is not JSON is refused", () => {
    const source = bundle();
    writeFileSync(join(source.dir, "bundle.json"), "not json");
    expect(() => findRunningBundle(entryOf(source.dir))).toThrow(
      expect.objectContaining({ exitCode: exitCode.unusable }),
    );
  });

  test("a manifest that is a link is refused", () => {
    const source = bundle();
    const real = join(root, "real.json");
    writeFileSync(real, readFileSync(join(source.dir, "bundle.json")));
    rmSync(join(source.dir, "bundle.json"));
    symlinkSync(real, join(source.dir, "bundle.json"));
    expect(() => findRunningBundle(entryOf(source.dir))).toThrow(
      expect.objectContaining({ exitCode: exitCode.unusable }),
    );
  });

  test("an entry the manifest does not name is refused", () => {
    const source = bundle("0.0.1", { "lib/other.js": "x\n" });
    expect(() => findRunningBundle(entryOf(source.dir, "lib/other.js"))).toThrow(
      expect.objectContaining({
        exitCode: exitCode.unusable,
        message: expect.stringContaining("lib/main.js"),
      }),
    );
  });
});
