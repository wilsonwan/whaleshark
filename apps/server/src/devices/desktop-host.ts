import { folderMode, fileMode } from "../private-files.ts";
import { spawn } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { DeviceList } from "@whaleshark/protocol";
import { findOnPath, findProgram, pathFolders } from "../agent-program.ts";
import { agentVariable, programsOf, signalPrograms } from "../agent-programs.ts";
import { linuxSystems, readLinuxRelease } from "../linux-systems.ts";
import { keepClipboard } from "./desktop-clipboard.ts";
import { watchWindows } from "./desktop-windows.ts";
import { DeviceRefused } from "./platform.ts";

function installation(os: string) {
  const systems = linuxSystems(os);
  if (systems.includes("debian") || systems.includes("ubuntu"))
    return {
      desktop: "sudo apt install tigervnc-standalone-server openbox dbus-daemon ffmpeg",
      video: "sudo apt install ffmpeg",
    };
  if (systems.includes("fedora"))
    return {
      desktop:
        "sudo dnf install --allowerasing tigervnc-server-minimal openbox dbus-daemon ffmpeg-free openh264",
      video: "sudo dnf install --allowerasing ffmpeg-free openh264",
    };
  if (systems.includes("arch"))
    return {
      desktop: "sudo pacman -S tigervnc openbox dbus ffmpeg",
      video: "sudo pacman -S ffmpeg",
    };
  return undefined;
}

/** The program that makes the video of a desktop. */
export function findEncoder(path = process.env.PATH): string | undefined {
  return findProgram("ffmpeg", pathFolders(path));
}

export function desktopSetup(
  path = process.env.PATH,
  os = readLinuxRelease(),
): DeviceList["desktopSetup"] {
  const folders = pathFolders(path);
  const missing = [["Xtigervnc", "Xvnc"], ["openbox"], ["dbus-daemon"]]
    .filter((names) => !names.some((name) => findProgram(name, folders)))
    .map((names) => names.join(" or "));
  const forVideo = !missing.length;
  if (!findEncoder(path)) missing.push("ffmpeg");
  if (!missing.length) return;
  const command = installation(os)?.[forVideo ? "video" : "desktop"];
  return { missing, ...(command && { command }), ...(forVideo && { forVideo }) };
}

export interface DesktopHost {
  socket: string;
  env: NodeJS.ProcessEnv;
  enableControls?(): void;
  keepClipboard: (text: string) => void;
  /** Calls `changed` as `watchWindows` does, until the returned function is called. */
  watchWindows?(changed: (areOpen: boolean | undefined) => void): () => void;
  close(): Promise<void>;
}

function runtime(mark: string) {
  return join("/tmp", "whaleshark-" + mark);
}

async function clear(folder: string, mark: string) {
  const marks = new Set([mark]);
  signalPrograms(programsOf(marks), "SIGTERM");
  for (let i = 0; i < 12; i++) {
    await delay(25);
    const left = programsOf(marks);
    if (!left.length) break;
    if (i >= 8) signalPrograms(left, "SIGKILL");
  }
  rmSync(runtime(mark), { recursive: true, force: true });
  rmSync(join(folder, mark), { force: true });
}

export async function recoverDesktops(dataDir: string) {
  const folder = join(dataDir, "desktops");
  if (!existsSync(folder)) return;
  await Promise.all(
    readdirSync(folder)
      .filter((mark) => /^desk-[a-f0-9]{32}$/.test(mark))
      .map((mark) => clear(folder, mark)),
  );
}

function authority(cookie: Buffer) {
  const field = (value: Buffer) => {
    const size = Buffer.alloc(2);
    size.writeUInt16BE(value.length);
    return Buffer.concat([size, value]);
  };
  return Buffer.concat([
    Buffer.from([255, 255, 0, 0, 0, 0]),
    field(Buffer.from("MIT-MAGIC-COOKIE-1")),
    field(cookie),
  ]);
}

export async function launchDesktop(dataDir: string, ended: () => void): Promise<DesktopHost> {
  const folder = join(dataDir, "desktops");
  const mark = "desk-" + randomBytes(16).toString("hex");
  const root = runtime(mark);
  mkdirSync(folder, { recursive: true, mode: folderMode(folder) });
  writeFileSync(join(folder, mark), "", { flag: "wx", mode: fileMode(join(folder, mark)) });
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= clear(folder, mark));
  try {
    mkdirSync(root, { mode: folderMode(root) });
    const auth = join(root, "auth");
    const cookie = randomBytes(16);
    writeFileSync(auth, authority(cookie), { mode: fileMode(auth) });
    let number = randomInt(1000, 30000);
    while (existsSync("/tmp/.X" + number + "-lock") || existsSync("/tmp/.X11-unix/X" + number))
      number++;
    const display = ":" + number;
    const socket = join(root, "rfb");
    const bus = join(root, "bus");
    const env: NodeJS.ProcessEnv = {
      HOME: homedir(),
      PATH: process.env.PATH,
      USER: process.env.USER,
      LANG: process.env.LANG || "C.UTF-8",
      [agentVariable]: mark,
      DISPLAY: display,
      XAUTHORITY: auth,
      XDG_RUNTIME_DIR: root,
      DBUS_SESSION_BUS_ADDRESS: "unix:path=" + bus,
    };
    let failed = false;
    let ready = false;
    const run = (name: string, args: string[]) => {
      const child = spawn(name, args, { env, cwd: root, stdio: "ignore" });
      const gone = () => {
        if (failed || closing) return;
        failed = true;
        if (ready) ended();
      };
      child.once("error", gone);
      child.once("exit", gone);
    };
    const x = findOnPath("Xtigervnc", env) ?? "Xvnc";
    run("dbus-daemon", ["--session", "--nofork", "--address=unix:path=" + bus]);
    run(x, [
      display,
      "-geometry",
      "1920x1080",
      "-depth",
      "24",
      "-nolisten",
      "tcp",
      "-localhost",
      "-rfbport",
      "-1",
      "-rfbunixpath",
      socket,
      "-SecurityTypes",
      "None",
      "-auth",
      auth,
      "-noreset",
    ]);
    for (let n = 0; n < 200 && !failed; n++) {
      if (existsSync(socket) && existsSync(bus)) {
        run("openbox", ["--sm-disable"]);
        await delay(100);
        if (failed) break;
        ready = true;
        let controls = false;
        const xSocket = "/tmp/.X11-unix/X" + number;
        return {
          socket,
          env,
          close,
          enableControls() {
            if (controls || closing) return;
            controls = true;
            // Some distributions delegate AT-SPI registry activation to a systemd user session.
            const registry = findOnPath("at-spi2-registryd", env, [
              "/usr/libexec",
              "/usr/lib",
              "/usr/lib/at-spi2-core",
            ]);
            if (registry)
              spawn(registry, [], { env, cwd: root, stdio: "ignore" }).on("error", () => {});
          },
          keepClipboard: (text) => {
            if (!closing) keepClipboard(xSocket, cookie, text);
          },
          watchWindows: (changed) => watchWindows(xSocket, cookie, changed),
        };
      }
      await delay(25);
    }
    throw new DeviceRefused("The Linux desktop did not start. Check TigerVNC, D-Bus and Openbox.");
  } catch (error) {
    await close();
    throw error;
  }
}
