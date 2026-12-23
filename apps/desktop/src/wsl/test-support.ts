import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Spawn } from "../ssh/run-limited";

export const ids = {
  ubuntu: "{11111111-2222-3333-4444-555555555555}",
  debian: "{aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee}",
};

interface Entry {
  id: string;
  name: string;
  values?: string;
}

const root = "[HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss";

export function registry(first: string, entries: readonly Entry[]): string {
  const system = ({ id, name, values }: Entry) =>
    `${root}\\${id}]\r\n"DistributionName"="${name.replace(/["\\]/g, "\\$&")}"\r\n"State"=dword:00000001\r\n${values ?? '"Version"=dword:00000002\r\n"DefaultUid"=dword:000003e8\r\n'}\r\n`;
  return `Windows Registry Editor Version 5.00\r\n\r\n${root}]\r\n"DefaultDistribution"="${first}"\r\n"DefaultVersion"=dword:00000002\r\n\r\n${entries.map(system).join("")}`;
}

/** Stands in for `reg.exe` and `wsl.exe`. The scripts run in this computer's own shell. */
export function standInWindows(home: string) {
  const bin = join(home, "bin");
  const systemd = join(home, "systemd");
  mkdirSync(bin, { recursive: true });
  mkdirSync(systemd);
  const state: { registry?: string } = {};
  const calls: string[][] = [];
  const command = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  command("systemctl", "exit 0");
  const spawned: ChildProcess[] = [];
  const start = ((program: string, args: string[], options: Parameters<Spawn>[2]) => {
    calls.push([program.split("\\").at(-1)!, ...args]);
    const run = (file: string, words: string[]) => {
      const child = spawn(file, words, {
        ...options,
        cwd: home,
        env: { HOME: home, PATH: `${bin}:${process.env.PATH}` },
      });
      spawned.push(child);
      return child;
    };
    if (program.endsWith("\\reg.exe")) {
      if (state.registry === undefined) return run("/bin/sh", ["-c", "exit 1"]);
      writeFileSync(args[2]!, Buffer.from("\ufeff" + state.registry, "utf16le"));
      return run("/bin/sh", ["-c", "exit 0"]);
    }
    if (program.endsWith("\\cmd.exe"))
      return run("/bin/sh", / (-s) (hold)"$/.exec(args.at(-1)!)!.slice(1));
    const at = args.indexOf("--exec");
    if (at < 0) return run("/bin/sh", ["-c", "exit 0"]);
    const words = args.slice(at + 2);
    return run("/bin/sh", [
      ...words.slice(0, -1),
      words.at(-1)!.replaceAll("/run/systemd/system", systemd),
    ]);
  }) as unknown as Spawn;
  return { spawn: start, state, calls, spawned, command, systemd, bin };
}
