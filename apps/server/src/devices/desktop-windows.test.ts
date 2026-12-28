import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { readExactly } from "./adb.ts";
import { desktopSetup, findEncoder, launchDesktop, recoverDesktops } from "./desktop-host.ts";
import { watchWindows } from "./desktop-windows.ts";

const root = 17;
const clientList = 300;

interface FakeWindow {
  isDrawable?: boolean;
  isMapped?: boolean;
  place?: [left: number, top: number, width: number, height: number];
}

function folder() {
  const dir = mkdtempSync(join(tmpdir(), "ws-windows-"));
  onTestFinished(async () => {
    await recoverDesktops(dir);
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

/** An X server with these windows. `listed` is undefined without a window manager. */
class FakeX {
  listed: number | undefined = 0;
  readonly windows = new Map<number, FakeWindow>();
  accepts = true;
  answers = true;
  readonly asked: number[] = [];
  #peer: Socket | undefined;

  async start() {
    const path = join(folder(), "x");
    const server = createServer((peer) => {
      this.#peer = peer;
      peer.on("error", () => {});
      void this.#serve(peer).catch(() => {});
    });
    onTestFinished(() => {
      this.#peer?.destroy();
      server.close();
    });
    server.listen(path);
    await once(server, "listening");
    return path;
  }

  event(kind: number, atom = 0) {
    const event = Buffer.alloc(32);
    event[0] = kind;
    event.writeUInt32BE(atom, 8);
    this.#peer!.write(event);
  }

  drop() {
    this.#peer!.destroy();
  }

  async #serve(peer: Socket) {
    await readExactly(peer, 48);
    const setup = Buffer.alloc(44);
    setup[0] = this.accepts ? 1 : 0;
    setup.writeUInt16BE(9, 6);
    setup.writeUInt32BE(root, 40);
    peer.write(setup);
    for (let number = 1; ; number++) {
      const head = await readExactly(peer, 4);
      const body = await readExactly(peer, head.readUInt16BE(2) * 4 - 4);
      this.asked.push(head[0]!);
      const reply = this.answers && this.#reply(head[0]!, body);
      if (!reply) continue;
      reply.writeUInt16BE(number, 2);
      if (reply[0]) reply.writeUInt32BE((reply.length - 32) / 4, 4);
      peer.write(reply);
    }
  }

  #reply(opcode: number, body: Buffer) {
    if (opcode === 2) return;
    const reply = Buffer.alloc(opcode === 15 ? 32 + this.windows.size * 4 : 32);
    reply[0] = 1;
    if (opcode === 16) reply.writeUInt32BE(clientList, 8);
    if (opcode === 20 && this.listed !== undefined) {
      reply.writeUInt32BE(33, 8);
      reply.writeUInt32BE(this.listed, 16);
    }
    if (opcode === 15) {
      reply.writeUInt16BE(this.windows.size, 16);
      [...this.windows.keys()].forEach((id, i) => reply.writeUInt32BE(id, 32 + i * 4));
    }
    if (opcode !== 3 && opcode !== 14) return reply;
    const id = body.readUInt32BE(0);
    const window = id === root ? { place: [0, 0, 1920, 1080] as const } : this.windows.get(id);
    if (!window?.place) return Buffer.alloc(32);
    if (opcode === 3) {
      const { isDrawable = true, isMapped = true } = window as FakeWindow;
      reply.writeUInt16BE(isDrawable ? 1 : 2, 12);
      reply[26] = isMapped ? 2 : 0;
    } else {
      reply.writeInt16BE(window.place[0], 12);
      reply.writeInt16BE(window.place[1], 14);
      reply.writeUInt16BE(window.place[2], 16);
      reply.writeUInt16BE(window.place[3], 18);
    }
    return reply;
  }
}

async function follow(x: FakeX) {
  const heard: (boolean | undefined)[] = [];
  const stop = watchWindows(await x.start(), Buffer.alloc(16, 7), (areOpen) => heard.push(areOpen));
  onTestFinished(stop);
  const hears = (...expected: (boolean | undefined)[]) =>
    vi.waitFor(() => expect(heard).toEqual(expected), 4_000);
  return { heard, hears, stop };
}

test("a window that opens and the last one that closes are told once, and rest asks nothing", async () => {
  const x = new FakeX();
  const { hears, stop } = await follow(x);
  await hears(false);
  x.listed = 1;
  x.event(28, clientList);
  await hears(false, true);
  const asked = x.asked.length;
  x.event(28, 9);
  x.event(22);
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(x.asked).toHaveLength(asked);
  for (let i = 0; i < 20; i++) x.event(19);
  await vi.waitFor(() => expect(x.asked).toHaveLength(asked + 1));
  x.listed = 0;
  x.event(28, clientList);
  await hears(false, true, false);
  stop();
  await hears(false, true, false);
});

test("a window that only the X server knows counts when it can be seen", async () => {
  const x = new FakeX();
  x.windows.set(50, { place: [-100, -100, 1, 1] });
  x.windows.set(51, { place: [0, 0, 1920, 1080], isDrawable: false });
  x.windows.set(52, { place: [0, 0, 1920, 1080], isMapped: false });
  x.windows.set(53, { place: [1920, 0, 300, 300] });
  x.windows.set(54, {});
  const { hears } = await follow(x);
  await hears(false);
  x.windows.set(55, { place: [-10, -10, 200, 200] });
  x.event(19);
  await hears(false, true);
  x.windows.delete(55);
  x.event(17);
  await hears(false, true, false);
});

test("without a window manager, only a window that can be seen is certain", async () => {
  const x = new FakeX();
  x.listed = undefined;
  const { hears } = await follow(x);
  await hears(undefined);
  x.windows.set(50, { place: [0, 0, 200, 200] });
  x.event(19);
  await hears(undefined, true);
});

test("a refused, silent or lost X server cannot tell", async () => {
  const refusing = new FakeX();
  refusing.accepts = false;
  await (await follow(refusing)).hears(undefined);
  const silent = new FakeX();
  silent.answers = false;
  await (await follow(silent)).hears(undefined);
  const lost = new FakeX();
  const { hears } = await follow(lost);
  await hears(false);
  lost.drop();
  await hears(false, undefined);
});

const setup = desktopSetup();
const player = findEncoder("/usr/bin") && "/usr/bin/ffplay";
test.skipIf(process.platform !== "linux" || (setup && !setup.forVideo) || !player)(
  "a real desktop is empty until a black window opens, and again once it closes",
  async () => {
    const host = await launchDesktop(folder(), () => {});
    onTestFinished(() => host.close());
    const heard: (boolean | undefined)[] = [];
    onTestFinished(host.watchWindows!((areOpen) => heard.push(areOpen)));
    // Openbox may still be starting, and until then nobody can tell.
    await vi.waitFor(() => expect(heard.at(-1)).toBe(false), 10_000);
    heard.length = 0;
    const hears = (...expected: boolean[]) =>
      vi.waitFor(() => expect(heard).toEqual(expected), 10_000);
    const program = spawn(player!, ["-f", "lavfi", "color=black:s=300x200"], {
      env: host.env,
      stdio: "ignore",
    });
    onTestFinished(() => {
      program.kill();
    });
    await hears(true);
    program.kill();
    await hears(true, false);
  },
  30_000,
);
