import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readBounded } from "./bounded-file";
import type { WindowsServerMode } from "./server-channels";
import type { Instance } from "./instance";
import { ChoiceStore } from "./wsl/choice";

const files = {
  read: (path: string) => readBounded(path, 4096),
  usedLinux: (folder: string) =>
    !!new ChoiceStore(folder).read() || existsSync(join(folder, "linux-setup.json")),
  save(folder: string, path: string, text: string) {
    mkdirSync(folder, { recursive: true });
    const temporary = path + "." + randomUUID();
    writeFileSync(temporary, text, { flag: "wx" });
    renameSync(temporary, path);
  },
};

function saved(path: string, system: typeof files): WindowsServerMode | undefined {
  try {
    const value = JSON.parse(system.read(path)) as { mode?: unknown };
    if (value.mode === "windows" || value.mode === "wsl") return value.mode;
  } catch {
    return undefined;
  }
}

export function windowsLocal(system: {
  platform: string;
  arch: string;
  smoke: boolean;
  packaged: boolean;
  instance: Instance["kind"];
  folder: string;
}) {
  if (system.platform !== "windows" || system.smoke) return;
  const choice = windowsServer(system.folder);
  return {
    ...choice,
    canStart:
      choice.active === "windows" &&
      system.packaged &&
      system.instance === "default" &&
      system.arch === "x64",
  };
}

export function windowsServer(folder: string, system = files) {
  const path = join(folder, "windows-server.json");
  const active = saved(path, system) ?? (system.usedLinux(folder) ? "wsl" : "windows");
  let selected: WindowsServerMode = active;
  return {
    active,
    selected: () => selected,
    choose(mode: WindowsServerMode) {
      try {
        system.save(folder, path, JSON.stringify({ mode }) + "\n");
        selected = mode;
        return { ok: true };
      } catch {
        return {
          ok: false,
          message:
            "Could not save the server choice. Check free space and write access to Whaleshark’s settings folder, then try again.",
        };
      }
    },
  };
}
