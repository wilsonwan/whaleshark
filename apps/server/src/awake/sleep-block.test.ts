import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { busSocketPath, decodeMessage, encodeCall } from "./message-bus.ts";
import {
  blockSleep,
  hasGnomeSignInScreen,
  systemSleepBlock,
  type SleepBlock,
} from "./sleep-block.ts";
import { runsInWsl } from "../wsl.ts";
import { systemSessionClock } from "../timeline.ts";

const gnome = "org.gnome.SessionManager";
const kde = "org.freedesktop.PowerManagement";

let folder: string;
let bus: StandInBus;
let blocks: SleepBlock[];

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "whaleshark-awake-"));
  bus = new StandInBus();
  await bus.listen(join(folder, "bus"));
  blocks = [];
});

afterEach(async () => {
  for (const block of blocks) block.release();
  await bus.close();
  rmSync(folder, { recursive: true });
});

/** Answers as a message bus does, with the names in `owners`, and notes each `Inhibit`. */
class StandInBus {
  owners = new Map<string, string>();
  refuses = new Set<string>();
  requests: { service: string; flags: number }[] = [];
  open = new Set<Socket>();
  #server: Server;

  constructor() {
    this.#server = createServer((socket) => this.#accept(socket));
  }

  listen(path: string): Promise<void> {
    return new Promise((resolve) => this.#server.listen(path, resolve));
  }

  close(): Promise<void> {
    this.drop();
    return new Promise((resolve) => this.#server.close(() => resolve()));
  }

  drop(): void {
    for (const socket of this.open) socket.destroy();
  }

  #accept(socket: Socket): void {
    this.open.add(socket);
    socket.on("close", () => this.open.delete(socket));
    socket.on("error", () => {});
    let signedIn = false;
    socket.on("data", (chunk: Buffer) => {
      let bytes = chunk;
      if (!signedIn && bytes.includes("AUTH")) return void socket.write("OK 0123\r\n");
      if (!signedIn) {
        signedIn = true;
        bytes = bytes.subarray("BEGIN\r\n".length);
      }
      while (bytes.length > 0) {
        const length = decodeMessage(bytes)!.length;
        this.#answer(socket, bytes.subarray(0, length));
        bytes = bytes.subarray(length);
      }
    });
  }

  #answer(socket: Socket, call: Buffer): void {
    const serial = call.readUInt32LE(8);
    const text = call.toString("latin1");
    const named = [gnome, kde].find((name) => text.includes(name));
    if (text.includes("Hello")) return void socket.write(reply(serial, ":1.7"));
    if (text.includes("GetNameOwner")) {
      const owner = this.owners.get(named!);
      return void socket.write(owner ? reply(serial, owner) : reply(serial, "No owner", true));
    }
    if (this.refuses.has(named!)) return void socket.write(reply(serial, "Refused", true));
    this.requests.push({ service: named!, flags: call.readUInt32LE(call.length - 4) });
    socket.write(reply(serial, 5));
  }
}

/** A D-Bus reply in bytes, laid out by hand as the specification has it. */
function reply(to: number, value: string | number, failed = false): Buffer {
  const number = (n: number) => Buffer.from(new Uint32Array([n]).buffer);
  const body =
    typeof value === "number"
      ? number(value)
      : Buffer.concat([number(Buffer.byteLength(value)), Buffer.from(`${value}\0`)]);
  const fields = Buffer.concat([
    Buffer.from([5, 1, "u".charCodeAt(0), 0]),
    number(to),
    Buffer.from([
      8,
      1,
      "g".charCodeAt(0),
      0,
      1,
      (typeof value === "number" ? "u" : "s").charCodeAt(0),
      0,
    ]),
  ]);
  const start = Buffer.concat([
    Buffer.from(["l".charCodeAt(0), failed ? 3 : 2, 1, 1]),
    number(body.length),
    number(1),
    number(fields.length),
    fields,
  ]);
  return Buffer.concat([start, Buffer.alloc(-start.length & 7), body]);
}

/** Holds as `systemd-inhibit … cat` does, with a file that exists as long as the lock. */
const holds = () => ({
  command: "sh",
  args: ["-c", `touch "$1"; cat; rm "$1"`, "sh", lockFile()],
});
const refuses = { command: "sh", args: ["-c", "exit 1"] };
const lockFile = () => join(folder, "lock");
const locked = () => existsSync(lockFile());

function block(
  lock = holds(),
  signInScreen = false,
  busPath: string | undefined = join(folder, "bus"),
) {
  const made = blockSleep({ busPath, uid: 1000, lock, signInScreen: async () => signInScreen });
  blocks.push(made);
  return made;
}

test("without a desktop, logind's lock is held until the release", async () => {
  const made = block();
  expect(await made.check()).toBeUndefined();
  expect(locked()).toBe(true);
  made.release();
  await vi.waitFor(() => expect(locked()).toBe(false));
  expect(bus.open.size).toBe(0);
});

test("a computer without a message bus still gets logind's lock", async () => {
  expect(await block(holds(), false, join(folder, "missing")).check()).toBeUndefined();
  expect(locked()).toBe(true);
});

test("a refused or missing lock is a problem, and a later check tries again", async () => {
  expect(await block(refuses).check()).toBe("unavailable");
  expect(await block({ command: join(folder, "none"), args: [] }).check()).toBe("unavailable");
  const marker = join(folder, "allowed");
  const later = block({
    command: "sh",
    args: ["-c", `test -e "$1" && exec cat`, "sh", marker],
  });
  expect(await later.check()).toBe("unavailable");
  writeFileSync(marker, "");
  expect(await later.check()).toBeUndefined();
});

test("a sign-in screen with its own power manager is a problem", async () => {
  expect(await block(holds(), true).check()).toBe("sign-in-screen");
  expect(await block(refuses, true).check()).toBe("unavailable");
  expect(hasGnomeSignInScreen("Service=sshd\n\nService=gdm-launch-environment\n")).toBe(true);
  expect(hasGnomeSignInScreen("Service=gdm-password\n")).toBe(false);
});

test("a desktop is asked once, only to not sleep by itself, and gets no lock of logind", async () => {
  bus.owners.set(gnome, ":1.20");
  const made = block();
  expect(await made.check()).toBeUndefined();
  expect(await made.check()).toBeUndefined();
  expect(bus.requests).toEqual([{ service: gnome, flags: 4 }]);
  expect(locked()).toBe(false);
  made.release();
  await vi.waitFor(() => expect(bus.open.size).toBe(0));
});

test("a person who signs in later is asked at the next check, and logind's lock goes", async () => {
  const made = block();
  await made.check();
  expect(locked()).toBe(true);
  bus.owners.set(kde, ":1.30");
  expect(await made.check()).toBeUndefined();
  expect(bus.requests.map(({ service }) => service)).toEqual([kde]);
  await vi.waitFor(() => expect(locked()).toBe(false));
  bus.owners.delete(kde);
  await made.check();
  expect(locked()).toBe(true);
});

test("a desktop that starts again, and a bus that starts again, are asked again", async () => {
  bus.owners.set(gnome, ":1.20");
  const made = block();
  await made.check();
  bus.owners.set(gnome, ":1.40");
  await made.check();
  expect(bus.requests).toHaveLength(2);
  bus.drop();
  await vi.waitFor(() => expect(bus.open.size).toBe(0));
  await made.check();
  expect(bus.requests).toHaveLength(3);
});

test("a desktop that refuses leaves logind's lock", async () => {
  bus.owners.set(gnome, ":1.20");
  bus.refuses.add(gnome);
  expect(await block().check()).toBeUndefined();
  expect(locked()).toBe(true);
});

test("a release during a check holds nothing", async () => {
  bus.owners.set(gnome, ":1.20");
  const made = block();
  const checked = made.check();
  made.release();
  expect(await checked).toBeUndefined();
  await vi.waitFor(() => expect(bus.open.size).toBe(0));
  expect(locked()).toBe(false);
});

test("a server that is killed leaves nothing behind", async () => {
  bus.owners.set(gnome, ":1.20");
  const program = `
    const { blockSleep } = await import(${JSON.stringify(fileURLToPath(new URL("./sleep-block.ts", import.meta.url)))});
    const lock = ${JSON.stringify(holds())};
    const uid = 1000, signInScreen = async () => false;
    await blockSleep({ busPath: ${JSON.stringify(join(folder, "bus"))}, uid, lock, signInScreen }).check();
    await blockSleep({ busPath: undefined, uid, lock, signInScreen }).check();
    console.log("held");
    setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", program], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((resolve) => child.stdout.once("data", resolve));
  expect(locked()).toBe(true);
  expect(bus.open.size).toBe(1);
  child.kill("SIGKILL");
  await vi.waitFor(() => expect([locked(), bus.open.size]).toEqual([false, 0]), 5000);
});

test("Linux in WSL leaves it to the Windows app, and finds nothing in the way", async () => {
  expect(runsInWsl("6.6.87.2-microsoft-standard-WSL2")).toBe(true);
  expect(runsInWsl("6.8.0-51-generic")).toBe(false);
  const block = systemSleepBlock(systemSessionClock, true);
  blocks.push(block);
  expect(await block.check()).toBeUndefined();
});

test("the bus address is read as D-Bus writes it", () => {
  expect(busSocketPath("unix:path=/run/user/1000/bus")).toBe("/run/user/1000/bus");
  expect(busSocketPath("tcp:host=a;unix:guid=1,path=/tmp/a%20b")).toBe("/tmp/a b");
  expect(busSocketPath("unix:abstract=/tmp/x")).toBe("\0/tmp/x");
  expect(busSocketPath("unix:runtime=yes")).toBeUndefined();
});

test("a message in parts waits for the rest, and nonsense is refused", () => {
  const bytes = reply(9, "done");
  expect(decodeMessage(bytes.subarray(0, bytes.length - 1))).toBeUndefined();
  expect(decodeMessage(bytes)).toEqual({
    length: bytes.length,
    reply: { replyTo: 9, failed: false, value: "done" },
  });
  const call = { destination: "a.b", path: "/", interface: "a.b", member: "C" };
  expect(decodeMessage(encodeCall(1, call))?.reply).toBeUndefined();
  expect(() => decodeMessage(Buffer.from("HTTP/1.1 400 Bad Request"))).toThrow();
});
