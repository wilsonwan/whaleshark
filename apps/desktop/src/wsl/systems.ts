import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { windowsProgram, type Platform } from "../platform";
import { runLimited, type Spawn } from "../ssh/run-limited";

export interface LinuxSystem {
  /** The GUID that Windows knows the system by. It stays when the system is renamed. */
  id: string;
  name: string;
  /** Windows starts this one when nobody names another. */
  first: boolean;
  /** Nobody has opened it yet, so it has no user but its administrator. */
  unopened: boolean;
  /** Where Windows keeps the file that is the system's disk. */
  folder?: string;
}

export const wslKey = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss";
export const systemId = /^\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}$/;
/** Programs that make a Linux system for themselves, which they also change and remove. */
const madeByPrograms = /^(?:docker-desktop|rancher-desktop|podman-)/i;
const exportMs = 10_000;

type Value = string | number;

/** Reads the values under `Lxss` out of what `reg.exe export` writes. */
function readKeys(text: string): Map<string, Map<string, Value>> {
  const keys = new Map<string, Map<string, Value>>();
  let values: Map<string, Value> | undefined;
  for (const line of text.split(/\r?\n/)) {
    const section = /^\[.*\\Lxss(?:\\([^\\]+))?\]$/i.exec(line);
    if (section) {
      values = new Map();
      keys.set((section[1] ?? "").toLowerCase(), values);
      continue;
    }
    if (line.startsWith("[")) values = undefined;
    const item = /^"((?:[^"\\]|\\.)*)"=(?:"((?:[^"\\]|\\.)*)"|dword:([0-9a-f]{8}))$/i.exec(line);
    if (!item || !values) continue;
    values.set(
      item[1]!.toLowerCase(),
      item[3] === undefined ? item[2]!.replace(/\\(.)/g, "$1") : Number.parseInt(item[3], 16),
    );
  }
  return keys;
}

/** The WSL 2 systems a person made, the one Windows starts by itself first. */
export function parseSystems(text: string): LinuxSystem[] {
  const keys = readKeys(text);
  const first = String(keys.get("")?.get("defaultdistribution") ?? "").toLowerCase();
  const systems: LinuxSystem[] = [];
  for (const [id, values] of keys) {
    const name = values.get("distributionname");
    if (!systemId.test(id) || typeof name !== "string" || !name || madeByPrograms.test(name))
      continue;
    if (values.get("version") !== 2 || (values.get("state") ?? 1) !== 1) continue;
    const folder = values.get("basepath");
    systems.push({
      id,
      name,
      first: id === first,
      unopened: values.get("runoobe") === 1 && (values.get("defaultuid") ?? 0) === 0,
      ...(typeof folder === "string" && { folder }),
    });
  }
  return systems.toSorted(
    (a, b) => Number(b.first) - Number(a.first) || a.name.localeCompare(b.name),
  );
}

/** Empty when Windows has none, or has no WSL. Undefined when Windows did not say. */
export async function readSystems(options: {
  env: NodeJS.ProcessEnv;
  platform: Platform;
  spawn?: Spawn;
}): Promise<LinuxSystem[] | undefined> {
  const program = windowsProgram(options.env, "reg.exe");
  if (!program) return;
  let folder: string | undefined;
  try {
    folder = await mkdtemp(join(tmpdir(), "whaleshark-"));
    const file = join(folder, "systems.reg");
    const run = await runLimited(program, ["export", wslKey, file, "/y"], {
      ...options,
      timeoutMs: exportMs,
      maxBytes: 4096,
    });
    if (run.kind !== "done") return;
    if (run.exitCode !== 0) return [];
    return parseSystems((await readFile(file)).toString("utf16le"));
  } catch {
    return;
  } finally {
    if (folder) await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}
