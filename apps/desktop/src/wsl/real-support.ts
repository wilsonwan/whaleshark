import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ServerRelease } from "@whaleshark/server-release";
import { expect, vi } from "vite-plus/test";
import { platformFor } from "../platform";
import { MachineRegistry } from "../ssh/machines";
import { MachineStore } from "../ssh/store";
import { Setup } from "../setup/actions";
import { ChoiceStore } from "./choice";
import { LinuxHere } from "./local";
import { linuxUser } from "./setup";
import { readSystems } from "./systems";
import { wslArguments } from "./transport";

/** Empty where no real Windows is to be used. */
export const name = process.env.WHALESHARK_WSL_SYSTEM ?? "";
const servers = process.env.WHALESHARK_WSL_SERVERS ?? "";
export const minute = 60_000;
export const user = linuxUser(userInfo().username);
export const home = `/home/${user}`;

export function releases(): ServerRelease[] {
  return readdirSync(servers)
    .toSorted()
    .map((file) => {
      const bytes = readFileSync(join(servers, file));
      const version = /^whaleshark-server-(.+)-linux-x64\.tar\.gz$/.exec(file)![1]!;
      const record = {
        name: file,
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
      return {
        version,
        files: {
          "linux-x64": record,
          "linux-arm64": { ...record, name: file.replace("x64", "arm64") },
        },
      };
    });
}

export const run = async (args: string[]) =>
  (
    await promisify(execFile)("wsl.exe", args, { env: { ...process.env, WSL_UTF8: "1" } })
  ).stdout.replaceAll("\0", "");
export const running = async () => (await run(["--list", "--running", "--quiet"])).includes(name);
export const inLinux = (script: string, root = false) => run(wslArguments(name, script, root));

/** Each `wsl.exe`. Asked of Windows, because a command in Linux would itself keep Linux running. */
export async function windowsPrograms() {
  const query = `ConvertTo-Json -Compress @(Get-CimInstance Win32_Process -Filter "Name='wsl.exe'" | ForEach-Object { @{ id = $_.ProcessId; parent = $_.ParentProcessId; words = "$($_.CommandLine)" } })`;
  const { stdout } = await promisify(execFile)("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    query,
  ]);
  return JSON.parse(stdout) as { id: number; parent: number; words: string }[];
}

/** What may keep Linux running. Reading it starts a program in Linux, so ask Windows first. */
export async function stillRunning(): Promise<string> {
  const programs = await windowsPrograms();
  return [
    "Each wsl.exe in Windows:",
    ...programs.map(({ id, parent, words }) => `${id}, started by ${parent}: ${words}`),
    "The processes in Linux:",
    await inLinux("ps -eo pid,ppid,stat,etime,args", true),
  ].join("\n");
}

/** The parts of the app that reach, set up and use the server in the system of the check. */
export async function startApp(folder: string, release: ServerRelease) {
  const platform = platformFor("win32");
  const linux = new LinuxHere({
    platform,
    env: process.env,
    folder,
    app: { name: "whaleshark-desktop", version: release.version },
    log: console.log,
  });
  const machines = new MachineRegistry({
    local: linux.connection,
    store: new MachineStore(folder, Date.now, platform),
    gate: { refresh: async () => ({ ok: true }) },
    connect: () => linux.connection,
    describe: async () => ({ error: "unused" }),
  });
  const setup = new Setup({
    home: homedir(),
    env: process.env,
    registry: machines,
    commands: { get: () => linux.commands },
    release,
    linux,
  });
  const seen = new Set<string>();
  linux.connection.onStateChange((state) => {
    const { state: name, starting } = state as { state: string; starting?: boolean };
    seen.add(starting ? "starting" : name);
  });
  machines.start();
  const until = (expected: object) =>
    vi.waitFor(() => expect(linux.connection.state).toMatchObject(expected), {
      timeout: minute,
      interval: 100,
    });
  return {
    linux,
    setup,
    until,
    seen,
    close: () => {
      machines.close();
      linux.close();
    },
  };
}

export async function chooseSystem(folder: string): Promise<void> {
  const systems = await readSystems({ env: process.env, platform: platformFor("win32") });
  const system = systems?.find((item) => item.name === name);
  expect(system).toMatchObject({ unopened: false });
  new ChoiceStore(folder).write({ system: system!.id, served: false });
}
