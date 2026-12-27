import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { processesWith } from "../test-processes.ts";
import { readExactly } from "./adb.ts";
import { keepClipboard } from "./desktop-clipboard.ts";
import { desktopSetup, launchDesktop, recoverDesktops } from "./desktop-host.ts";
import { openRfb, readRfb, request } from "./rfb.ts";

function folder() {
  const dir = mkdtempSync(join(tmpdir(), "ws-desk-host-"));
  onTestFinished(async () => {
    await recoverDesktops(dir);
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test("the missing programs and the command match the computer and are checked again", () => {
  const dir = folder();
  expect(desktopSetup(dir, "ID=unknown")).toEqual({
    missing: ["Xtigervnc or Xvnc", "openbox", "dbus-daemon", "ffmpeg"],
  });
  expect(desktopSetup(dir, 'ID_LIKE="ubuntu debian"')?.command).toBe(
    "sudo apt install tigervnc-standalone-server openbox dbus-daemon ffmpeg",
  );
  expect(desktopSetup(dir, "ID=fedora")?.command).toBe(
    "sudo dnf install --allowerasing tigervnc-server-minimal openbox dbus-daemon ffmpeg-free openh264",
  );
  expect(desktopSetup(dir, "ID=arch")?.command).toBe("sudo pacman -S tigervnc openbox dbus ffmpeg");
  for (const program of ["Xvnc", "openbox", "dbus-daemon"])
    writeFileSync(join(dir, program), "", { mode: 0o700 });
  expect(desktopSetup(dir, "ID=debian")).toEqual({
    missing: ["ffmpeg"],
    command: "sudo apt install ffmpeg",
    forVideo: true,
  });
  writeFileSync(join(dir, "ffmpeg"), "", { mode: 0o700 });
  expect(desktopSetup(dir)).toBeUndefined();
});

function fakePrograms(dir: string) {
  for (const [name, script] of [
    ["Xtigervnc", 'echo "$@" >args; touch rfb'],
    ["openbox", ":"],
    ["at-spi2-registryd", 'echo "$DBUS_SESSION_BUS_ADDRESS" >>registry'],
    ["dbus-daemon", "touch bus"],
  ] as const)
    writeFileSync(join(dir, name), "#!/bin/sh\n" + script + "\nexec sleep 60\n", { mode: 0o700 });
  return dir + ":/usr/bin:/bin";
}

test.skipIf(process.platform !== "linux")(
  "a private screen and bus, with no inherited display and no detached program left",
  async () => {
    const dir = folder();
    vi.stubEnv("PATH", fakePrograms(dir));
    for (const name of [
      "DISPLAY",
      "DBUS_SESSION_BUS_ADDRESS",
      "WAYLAND_DISPLAY",
      "AT_SPI_BUS_ADDRESS",
      "XAUTHORITY",
      "XDG_RUNTIME_DIR",
    ])
      vi.stubEnv(name, "personal");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const host = await launchDesktop(dir, () => {});
    const root = host.env.XDG_RUNTIME_DIR!;
    expect(Object.values(host.env)).not.toContain("personal");
    expect(host.env.DBUS_SESSION_BUS_ADDRESS).toBe("unix:path=" + join(root, "bus"));
    expect(statSync(root).mode & 0o777).toBe(0o700);
    expect(readFileSync(host.env.XAUTHORITY!).includes("MIT-MAGIC-COOKIE-1")).toBe(true);
    const args = readFileSync(join(root, "args"), "utf8");
    expect(args).toContain("-nolisten tcp -localhost -rfbport -1 -rfbunixpath " + host.socket);
    expect(args).toContain("-auth " + host.env.XAUTHORITY);
    const registry = join(root, "registry");
    expect(existsSync(registry)).toBe(false);
    host.enableControls!();
    host.enableControls!();
    await vi.waitFor(() =>
      expect(readFileSync(registry, "utf8")).toBe(host.env.DBUS_SESSION_BUS_ADDRESS + "\n"),
    );
    const child = spawn("sleep", ["60"], { env: host.env, detached: true, stdio: "ignore" });
    await once(child, "spawn");
    const exited = once(child, "exit");
    await host.close();
    expect(await exited).toEqual([null, "SIGTERM"]);
    expect(existsSync(root)).toBe(false);
  },
);

test.skipIf(process.platform !== "linux")(
  "after a killed server only its own marked desktops are cleared",
  async () => {
    const dir = folder(),
      other = folder();
    const start = async (dataDir: string) => {
      const file = new URL("./desktop-host.ts", import.meta.url).href;
      const program =
        "import {launchDesktop} from " +
        JSON.stringify(file) +
        ";const host=await launchDesktop(process.cwd(),()=>{});console.log(host.socket);";
      const child = spawn(process.execPath, ["--input-type=module", "-e", program], {
        cwd: dataDir,
        env: { PATH: fakePrograms(dataDir) },
      });
      onTestFinished(() => {
        child.kill();
      });
      const socket = String((await once(child.stdout, "data"))[0]).trim();
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
      return socket;
    };
    const own = await start(dir),
      another = await start(other);
    expect(processesWith(dir).length).toBeGreaterThan(0);
    await recoverDesktops(dir);
    expect(processesWith(dir)).toEqual([]);
    expect(existsSync(own)).toBe(false);
    expect(existsSync(another)).toBe(true);
    expect(processesWith(other).length).toBeGreaterThan(0);
  },
);

const setup = desktopSetup();
const missing = setup?.forVideo ? undefined : setup?.missing;
test.skipIf(process.platform !== "linux" || !!missing)(
  "a real TigerVNC desktop gives a complete picture" +
    (missing ? " (missing " + missing.join(", ") + ")" : ""),
  async () => {
    const host = await launchDesktop(folder(), () => {});
    onTestFinished(() => host.close());
    const { socket, initial } = await openRfb(host.socket);
    expect(initial).toMatchObject({ width: 1920, height: 1080 });
    request(socket, initial, false);
    let received = false;
    await readRfb(
      socket,
      initial,
      () => {
        received = true;
        socket.destroy();
      },
      () => {},
    ).catch(() => {});
    expect(received).toBe(true);
  },
);

test.skipIf(process.platform !== "linux")(
  "X owns restored UTF-8 text without a viewer until the next copy",
  async () => {
    const path = join(folder(), "x");
    const server = createServer();
    onTestFinished(() => {
      server.close();
    });
    server.listen(path);
    await once(server, "listening");
    const connected = once(server, "connection");
    const cookie = Buffer.alloc(16, 7);
    keepClipboard(path, cookie, "old 🌺");
    const peer = (await connected)[0] as Socket;
    onTestFinished(() => {
      peer.destroy();
    });
    expect((await readExactly(peer, 48)).subarray(32)).toEqual(cookie);
    const setup = Buffer.alloc(44);
    setup[0] = 1;
    setup.writeUInt16BE(9, 6);
    setup.writeUInt32BE(42, 12);
    setup.writeUInt16BE(65535, 26);
    setup.writeUInt32BE(17, 40);
    peer.write(setup);
    for (const [index, name] of ["CLIPBOARD", "TARGETS", "UTF8_STRING"].entries()) {
      const header = await readExactly(peer, 8);
      expect(header[0]).toBe(16);
      const body = await readExactly(peer, header.readUInt16BE(2) * 4 - 8);
      expect(body.toString("utf8", 0, header.readUInt16BE(4))).toBe(name);
      const reply = Buffer.alloc(32);
      reply[0] = 1;
      reply.writeUInt32BE(index + 100, 8);
      peer.write(reply);
    }
    const window = await readExactly(peer, 32);
    expect(window.readUInt32BE(8)).toBe(17);
    const owner = await readExactly(peer, 16);
    expect(owner[0]).toBe(22);
    expect(owner.readUInt32BE(4)).toBe(42);
    expect(owner.readUInt32BE(8)).toBe(100);
    for (const target of [101, 102]) {
      const event = Buffer.alloc(32);
      event[0] = 30;
      event.writeUInt32BE(42, 8);
      event.writeUInt32BE(16, 12);
      event.writeUInt32BE(100, 16);
      event.writeUInt32BE(target, 20);
      event.writeUInt32BE(44, 24);
      peer.write(event);
      const answer = await readExactly(peer, 32);
      expect(answer[0]).toBe(18);
      expect(answer.readUInt32BE(8)).toBe(44);
      expect(answer.subarray(24)).toEqual(
        target === 101 ? Buffer.of(0, 0, 0, 101, 0, 0, 0, 102) : Buffer.from("old 🌺"),
      );
      expect((await readExactly(peer, 44))[12]).toBe(31);
    }
    const clear = Buffer.alloc(32);
    clear[0] = 29;
    peer.write(clear);
    peer.resume();
    await vi.waitFor(() => expect(peer.readableEnded).toBe(true));
  },
);
