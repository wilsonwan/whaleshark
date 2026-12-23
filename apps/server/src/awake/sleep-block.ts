import { spawn, type ChildProcess } from "node:child_process";
import type { AwakeProblem } from "@whaleshark/protocol";
import { runProgram } from "../agent-versions.ts";
import type { SessionClock } from "../timeline.ts";
import { runsInWsl } from "../wsl.ts";
import { busSocketPath, MessageBus, type BusCall } from "./message-bus.ts";

const who = "Whaleshark";
const why = "An agent is working";
const lockMs = 5_000;

/** Keeps the computer from going to sleep by itself, until it is released. */
export interface SleepBlock {
  /**
   * Asks for what is not held yet, or no longer. Gives what is in the way of keeping the computer
   * awake. It never rejects.
   */
  check(): Promise<AwakeProblem | undefined>;
  /** Lets go at once. A check that still runs holds nothing afterwards. */
  release(): void;
}

export interface SleepBlockSources {
  busPath: string | undefined;
  uid: number;
  /** The command that takes logind's lock. It holds the lock until its stdin ends. */
  lock: { command: string; args: readonly string[] };
  /** Whether the sign-in screen runs a power manager of its own. */
  signInScreen(): Promise<boolean>;
}

/** GNOME's `Inhibit` takes a set of flags, in which 4 is going to sleep because nobody is there. */
const sleepWhenIdle = 4;

/**
 * What a desktop offers to stop its own power manager. GNOME, Cinnamon and MATE have the first, KDE
 * Plasma and Xfce the second. Both stop only the sleep that comes by itself.
 */
const desktops: readonly Required<BusCall>[] = [
  {
    destination: "org.gnome.SessionManager",
    path: "/org/gnome/SessionManager",
    interface: "org.gnome.SessionManager",
    member: "Inhibit",
    args: [who, 0, why, sleepWhenIdle],
  },
  {
    destination: "org.freedesktop.PowerManagement",
    path: "/org/freedesktop/PowerManagement/Inhibit",
    interface: "org.freedesktop.PowerManagement.Inhibit",
    member: "Inhibit",
    args: [who, why],
  },
];

/** One lock of logind, held by a child that ends when this process does. */
class LoginLock {
  #child: ChildProcess;
  readonly held: Promise<boolean>;
  ended = false;

  constructor({ command, args }: SleepBlockSources["lock"]) {
    this.#child = spawn(command, args, { cwd: "/", stdio: ["pipe", "pipe", "ignore"] });
    const { stdin, stdout } = this.#child;
    this.held = new Promise((resolve) => {
      const settle = (held: boolean) => {
        clearTimeout(timer);
        resolve(held);
      };
      const timer = setTimeout(() => {
        this.release();
        settle(false);
      }, lockMs);
      const end = () => {
        this.ended = true;
        settle(false);
      };
      stdout!.once("data", () => settle(true));
      this.#child.once("error", end);
      this.#child.once("exit", end);
    });
    stdin!.on("error", () => {});
    stdin!.write("\n");
  }

  release(): void {
    this.#child.stdin?.end();
    this.ended = true;
  }
}

class SystemSleepBlock implements SleepBlock {
  #sources: SleepBlockSources;
  #bus: MessageBus | undefined;
  #owners = new Map<string, string>();
  #lock: LoginLock | undefined;
  #released = false;

  constructor(sources: SleepBlockSources) {
    this.#sources = sources;
  }

  async check(): Promise<AwakeProblem | undefined> {
    const [desktop, signInScreen] = await Promise.all([
      this.#askDesktops(),
      this.#sources.signInScreen(),
    ]);
    if (this.#released) return undefined;
    // KDE reads logind's idle lock as a wish to keep the screen on, so a desktop that took the
    // request does not get the lock too.
    if (desktop) this.#dropLock();
    else if (!(await this.#holdLock())) return "unavailable";
    return signInScreen ? "sign-in-screen" : undefined;
  }

  release(): void {
    this.#released = true;
    this.#dropLock();
    this.#dropBus();
  }

  async #askDesktops(): Promise<boolean> {
    try {
      const bus = await this.#openBus();
      if (!bus) return false;
      for (const desktop of desktops) await this.#ask(bus, desktop);
      return this.#owners.size > 0;
    } catch {
      this.#dropBus();
      return false;
    }
  }

  async #openBus(): Promise<MessageBus | undefined> {
    if (this.#bus && !this.#bus.closed) return this.#bus;
    this.#dropBus();
    const { busPath, uid } = this.#sources;
    if (busPath === undefined) return undefined;
    const bus = await MessageBus.open(busPath, uid);
    if (this.#released) {
      bus.close();
      return undefined;
    }
    this.#bus = bus;
    return bus;
  }

  async #ask(bus: MessageBus, desktop: Required<BusCall>): Promise<void> {
    const name = desktop.destination;
    const owner = await bus.owner(name);
    if (owner !== undefined && this.#owners.get(name) === owner) return;
    this.#owners.delete(name);
    if (owner === undefined) return;
    try {
      await bus.call(desktop);
      this.#owners.set(name, owner);
    } catch (error) {
      if (bus.closed) throw error;
    }
  }

  async #holdLock(): Promise<boolean> {
    if (!this.#lock || this.#lock.ended) this.#lock = new LoginLock(this.#sources.lock);
    return this.#lock.held;
  }

  #dropLock(): void {
    this.#lock?.release();
    this.#lock = undefined;
  }

  #dropBus(): void {
    this.#bus?.close();
    this.#bus = undefined;
    this.#owners.clear();
  }
}

export function blockSleep(sources: SleepBlockSources): SleepBlock {
  return new SystemSleepBlock(sources);
}

/**
 * GNOME's sign-in screen runs a power manager of its own, which no other user can hold off. GDM
 * starts that session under this service name.
 */
export function hasGnomeSignInScreen(sessions: string): boolean {
  return /^Service=gdm-launch-environment$/m.test(sessions);
}

async function readSignInScreen(clock: SessionClock): Promise<boolean> {
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin" };
  const loginctl = (args: string[]) =>
    runProgram({ command: "loginctl", args, env, cwd: "/", clock });
  const list = await loginctl(["list-sessions", "--no-legend", "--no-pager"]);
  const ids = (list?.stdout ?? "")
    .split("\n")
    .flatMap((line) => line.trim().split(/\s+/, 1))
    .filter((id) => /^[A-Za-z0-9]+$/.test(id));
  if (ids.length === 0) return false;
  const shown = await loginctl(["show-session", ...ids, "--property=Service"]);
  return hasGnomeSignInScreen(shown?.stdout ?? "");
}

/** Linux in WSL cannot hold Windows awake. The Windows app does that while an agent works. */
const heldByWindowsApp: SleepBlock = { check: async () => undefined, release: () => {} };

/** What this computer offers a service of the user, without rights it does not have. */
export function systemSleepBlock(clock: SessionClock, inWsl = runsInWsl()): SleepBlock {
  if (inWsl) return heldByWindowsApp;
  const uid = process.getuid!();
  const { DBUS_SESSION_BUS_ADDRESS: address, XDG_RUNTIME_DIR: runtime } = process.env;
  return blockSleep({
    busPath: address ? busSocketPath(address) : `${runtime || `/run/user/${uid}`}/bus`,
    uid,
    lock: {
      command: "systemd-inhibit",
      args: [
        "--no-ask-password",
        "--what=idle",
        "--mode=block",
        `--who=${who}`,
        `--why=${why}`,
        "cat",
      ],
    },
    signInScreen: () => readSignInScreen(clock),
  });
}
