import { spawn as nodeSpawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { delimiter } from "node:path";
import { backgroundSwitch } from "./background";
import { takeOverSwitch } from "./instance";
import type { Spawn } from "./ssh/run-limited";
import { placeSwitch } from "./window";

/** Proves to a new Windows version that the update started it. */
export const updateTokenSwitch = "update-token";

const oneTimeSwitches = [takeOverSwitch, placeSwitch, updateTokenSwitch];

const startMs = 60_000;

const shells = ["/bin/bash", "/bin/sh"];
/**
 * Node passes on every file that Chromium holds open, which would keep the old image mounted. Only
 * Bash can close a file with a number over 9; as another shell, `sh` starts the program as it is.
 */
const startClean = `if [ -n "\${BASH_VERSION:-}" ]; then
  for file in /proc/self/fd/*; do
    number=\${file##*/}
    [ "$number" -le 2 ] || eval "exec $number>&-"
  done
fi
exec "$@"`;

/** What the app was started with, for a version that takes over this start. */
export function passedOnArguments(argv: readonly string[]) {
  const addedByAppRun = argv.includes("--whaleshark-userns-blocked");
  return argv
    .slice(1)
    .filter(
      (arg) =>
        !oneTimeSwitches.some((name) => arg === `--${name}` || arg.startsWith(`--${name}=`)) &&
        !(addedByAppRun && (arg === "--no-sandbox" || arg === "--whaleshark-userns-blocked")),
    );
}

/** What a running app starts again with. It starts `hidden` only when it is hidden now. */
export function ownArguments(argv: readonly string[], hidden = false) {
  const background = `--${backgroundSwitch}`;
  const own = passedOnArguments(argv).filter((arg) => arg !== background);
  return hidden ? [...own, background] : own;
}

/** The environment without what an AppImage and its `AppRun` put there, which names a folder that goes away. */
export function outsideImage(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { APPDIR: mount, APPIMAGE: _image, ARGV0: _name, OWD: _folder, ...rest } = env;
  if (!mount) return rest;
  for (const key of ["LD_LIBRARY_PATH", "XDG_DATA_DIRS"]) {
    const kept = rest[key]?.split(delimiter).filter((path) => !path.startsWith(mount + "/"));
    if (kept?.length) rest[key] = kept.join(delimiter);
    else delete rest[key];
  }
  return rest;
}

/**
 * Starts an AppImage in place of the running app. Electron's `relaunch` cannot: its helper runs
 * with "no new privileges", and then the setuid `fusermount3` cannot mount the image.
 */
export class Successor {
  readonly #argv: readonly string[];
  readonly #env: NodeJS.ProcessEnv;
  readonly #spawn: Spawn;
  #expected?: { arg: string; started: () => void };

  constructor(argv: readonly string[], env: NodeJS.ProcessEnv, spawn: Spawn = nodeSpawn) {
    this.#argv = argv;
    this.#env = env;
    this.#spawn = spawn;
  }

  /** Resolves once the new app runs and waits for this one to end. Rejects when it does not get there. */
  async start(image: string, place: string): Promise<void> {
    if (this.#expected) throw new Error("Another start is under way");
    const arg = `--${takeOverSwitch}=${randomUUID()}`;
    const output = process.stderr.isTTY ? "ignore" : "inherit";
    let timer: NodeJS.Timeout | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        this.#expected = { arg, started: resolve };
        const child = this.#spawn(
          shells.find((path) => existsSync(path))!,
          [
            "-c",
            startClean,
            "sh",
            image,
            ...ownArguments(this.#argv),
            arg,
            `--${placeSwitch}=${place}`,
          ],
          { detached: true, stdio: ["ignore", output, output], env: outsideImage(this.#env) },
        );
        child.once("error", reject);
        child.once("exit", () => reject(new Error("The new version ended before it was ready")));
        child.unref();
        timer = setTimeout(() => {
          if (child.pid) process.kill(-child.pid, "SIGKILL");
          reject(new Error("The new version did not get ready in time"));
        }, startMs);
      });
    } finally {
      clearTimeout(timer);
      this.#expected = undefined;
    }
  }

  /** Whether another start of the app, seen by its arguments, is one that takes over. */
  sees(args: readonly string[]): boolean {
    if (!args.some((arg) => arg.startsWith(`--${takeOverSwitch}=`))) return false;
    if (this.#expected && args.includes(this.#expected.arg)) this.#expected.started();
    return true;
  }
}
