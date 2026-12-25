import { execFileSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { ownArguments, outsideImage, passedOnArguments, Successor } from "./restart";
import { until } from "./ssh/test-support";
import { linuxImage } from "./update/installation";
import { keptPath } from "./update/images";

let root: string;
let image: string;
const place = "1,2,800,600,normal";

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "restart-")));
  image = join(root, "an image");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function script(path: string, text: string) {
  writeFileSync(path, "#!/bin/sh\n" + text, { mode: 0o755 });
}

test("a new start gets the person's own switches only", () => {
  expect(
    ownArguments([
      "/mount/whaleshark",
      "--no-sandbox",
      "--whaleshark-userns-blocked",
      "--data-dir=/a b",
      "--in-background",
      "--takes-over=x",
      "--window-place=1",
    ]),
  ).toEqual(["--data-dir=/a b"]);
  expect(ownArguments(["app", "--no-sandbox"])).toEqual(["--no-sandbox"]);
});

const onceStarted = [
  "Whaleshark.exe",
  "--in-background",
  "--update-token=x",
  "--takes-over=x",
  "--window-place=1",
  "--data-dir=C:\\a b",
];

test("a new version starts hidden only when the app is hidden now", () => {
  expect(ownArguments(onceStarted)).toEqual(["--data-dir=C:\\a b"]);
  expect(ownArguments(onceStarted, true)).toEqual(["--data-dir=C:\\a b", "--in-background"]);
  expect(ownArguments(["Whaleshark.exe"], true)).toEqual(["--in-background"]);
});

test("the version that takes over a start gets all of it but the one-time switches", () => {
  expect(passedOnArguments(onceStarted)).toEqual(["--in-background", "--data-dir=C:\\a b"]);
});

test("a new start gets nothing that names the mount of the old image", () => {
  expect(
    outsideImage({
      APPDIR: "/mount",
      APPIMAGE: "/a",
      ARGV0: "a",
      OWD: "/",
      LD_LIBRARY_PATH: "/mount/usr/lib",
      XDG_DATA_DIRS: "/mount/usr/share:/usr/share",
      HOME: "/home",
    }),
  ).toEqual({ XDG_DATA_DIRS: "/usr/share", HOME: "/home" });
  expect(outsideImage({ LD_LIBRARY_PATH: "/own" })).toEqual({ LD_LIBRARY_PATH: "/own" });
});

test("the old app may end once the new one asks for its place, and passes on no open file", async () => {
  const said = join(root, "said");
  script(
    image,
    `echo $$ > "${said}.pid"\nls -l /proc/$$/fd > "${said}.files"\nfor arg; do echo "$arg"; done > "${said}.part"\nmv "${said}.part" "${said}"\nexec sleep 20\n`,
  );
  const held = openSync(join(root, "held"), "w");
  const successor = new Successor(["app", "--own=a b"], { ...process.env, APPDIR: "/mount" });
  try {
    let started = false;
    const start = successor.start(image, place).then(() => (started = true));
    await until(() => existsSync(said), "the new app to start");
    const args = readFileSync(said, "utf8").trimEnd().split("\n");
    expect(args).toEqual([
      "--own=a b",
      expect.stringMatching(/^--takes-over=[a-f0-9-]{36}$/),
      `--window-place=${place}`,
    ]);
    expect(successor.sees(["app"])).toBe(false);
    expect(successor.sees(["app", "--takes-over=another"])).toBe(true);
    await Promise.resolve();
    expect(started).toBe(false);
    expect(successor.sees(["app", ...args])).toBe(true);
    await start;
    if (existsSync("/bin/bash"))
      expect(readFileSync(said + ".files", "utf8")).not.toContain(join(root, "held"));
  } finally {
    closeSync(held);
    if (existsSync(said + ".pid")) process.kill(Number(readFileSync(said + ".pid", "utf8")));
  }
});

test("a new app that ends or is not there is an error, and another try is possible", async () => {
  const successor = new Successor(["app"], process.env);
  await expect(successor.start(image, place)).rejects.toThrow("ended before it was ready");
  script(image, "exit 0\n");
  await expect(successor.start(image, place)).rejects.toThrow("ended before it was ready");
});

/** Runs the package's `AppRun` with a stand-in for the app that says which version it is. */
function appRun(path = process.env.PATH) {
  const mount = join(root, "mount");
  mkdirSync(mount);
  copyFileSync(join(import.meta.dirname, "../AppRun"), join(mount, "AppRun"));
  chmodSync(join(mount, "AppRun"), 0o755);
  script(join(mount, "whaleshark"), "echo new $$\n");
  script(image, "echo image\n");
  return (...args: string[]) =>
    execFileSync(join(mount, "AppRun"), args, {
      env: { PATH: path, APPIMAGE: image },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
}

test.each([true, false])(
  "repeated starts leave a personal backup alone with a stale marker: %s",
  (stale) => {
    const run = appRun();
    const kept = keptPath(image);
    script(kept, "echo mine\n");
    if (stale) linkSync(image, kept + ".identity");
    const backup = readFileSync(kept);
    expect(run()).toMatch(/^new/);
    expect(run()).toMatch(/^new/);
    expect(readFileSync(kept)).toEqual(backup);
  },
);

test("the second start of a new version that never showed its window brings the one before back", () => {
  const run = appRun();
  expect(run()).toMatch(/^new/);
  expect(readdirSync(root).sort()).toEqual(["an image", "mount"]);
  const kept = keptPath(image);
  script(kept, 'echo before "$@"\n');
  linkSync(kept, kept + ".identity");
  const [, pid] = run().split(" ");
  expect(readFileSync(kept + ".tried", "utf8")).toBe(pid + "\n");
  writeFileSync(kept + ".tried", String(process.pid));
  expect(run()).toMatch(/^new/);
  writeFileSync(kept + ".tried", pid);
  expect(run("--takes-over=token")).toMatch(/^new/);
  expect(run("--own=a b")).toBe("before --own=a b");
  expect(readdirSync(root).sort()).toEqual(["an image", "mount"]);
  expect(readFileSync(image, "utf8")).toContain("before");
});

test("an interruption just after rollback leaves the older image updatable without a retry file", () => {
  const run = appRun(`${root}:${process.env.PATH}`);
  const kept = keptPath(image);
  script(kept, "echo previous\n");
  linkSync(kept, kept + ".identity");
  writeFileSync(kept + ".tried", "2147483647");
  script(join(root, "mv"), 'command -p mv "$@" && exit 1\n');
  run();
  expect(readFileSync(image, "utf8")).toContain("previous");
  expect(() => linuxImage(image, process.getuid!())).not.toThrow();
  expect(existsSync(kept + ".identity")).toBe(false);
  expect(existsSync(kept + ".tried")).toBe(false);
});

test("an update cut short before the new version was in place leaves one file", () => {
  const run = appRun();
  linkSync(image, keptPath(image));
  linkSync(image, keptPath(image) + ".identity");
  expect(run()).toMatch(/^new/);
  expect(readdirSync(root).sort()).toEqual(["an image", "mount"]);
});
