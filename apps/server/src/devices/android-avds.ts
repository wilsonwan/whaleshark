import { readdir, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  maxDeviceNameLength,
  maxDeviceVersionLength,
  type EmulatorSettings,
} from "@whaleshark/protocol";
import { clean, type Environment } from "./android-tools.ts";

const mebibyte = 1024 ** 2;
/** The emulator gives newer systems this much, whatever the device asks for. */
const leastMemory = 2048 * mebibyte;
/** What an emulator takes beside the memory of its device. */
const ownMemory = 2048 * mebibyte;
const lastSystemLevel = /.*android-(\d+)/;
const fileName = /^([\w.-]{1,100})\.ini$/;

/** An emulator as it is kept on disk, whether or not it runs. */
export interface Avd {
  name: string;
  title: string;
  version?: string;
  /** The bytes of memory that it needs while it runs. */
  memory: number;
  /** The folder that holds it and maybe others. */
  folder: string;
  /** Only when this server made it. */
  settings?: EmulatorSettings;
}

export function avdFolder(env: Environment, home: string): string {
  if (env.ANDROID_AVD_HOME) return env.ANDROID_AVD_HOME;
  return join(env.ANDROID_USER_HOME || join(home, ".android"), "avd");
}

function readIni(text: string): Map<string, string> {
  return new Map(
    text.split(/\r?\n/).flatMap((line): [string, string][] => {
      const at = line.indexOf("=");
      return at < 1 ? [] : [[line.slice(0, at).trim(), line.slice(at + 1).trim()]];
    }),
  );
}

/** The version of Android that people know, from the number of its interface for apps. */
export function versionOf(level: number): string | undefined {
  if (level >= 33) return String(level - 20);
  if (level >= 31) return "12";
  return level >= 28 ? String(level - 19) : undefined;
}

function readMemory(size: string | undefined): number {
  const [, digits, unit] = /^(\d+)\s*([MG]?)B?$/i.exec(size ?? "") ?? [];
  const bytes = Number(digits ?? 0) * mebibyte * (unit?.toUpperCase() === "G" ? 1024 : 1);
  return Math.max(bytes, leastMemory) + ownMemory;
}

async function readAvd(folder: string, name: string): Promise<Avd | undefined> {
  const pointer = readIni(await readFile(join(folder, `${name}.ini`), "utf8"));
  const path = pointer.get("path");
  const config = readIni(
    await readFile(
      join(path && isAbsolute(path) ? path : join(folder, `${name}.avd`), "config.ini"),
      "utf8",
    ),
  );
  const image = config.get("image.sysdir.1") ?? pointer.get("target") ?? "";
  const version = versionOf(Number(lastSystemLevel.exec(image)?.[1] ?? 0));
  return {
    name,
    title: titleOf(config.get("avd.ini.displayname") || name),
    ...(version && { version: clean(version, maxDeviceVersionLength) }),
    memory: readMemory(config.get("hw.ramSize")),
    folder,
  };
}

export const titleOf = (name: string) =>
  clean(name.replaceAll("_", " "), maxDeviceNameLength) || "Android emulator";

/** Leaves out those whose files are not whole. */
export async function readAvds(folder: string): Promise<Avd[]> {
  const files = await readdir(folder).catch(() => []);
  const names = files.flatMap((file) => fileName.exec(file)?.[1] ?? []);
  const found = await Promise.all(
    names.map((name) => readAvd(folder, name).catch(() => undefined)),
  );
  return found.filter((avd) => avd !== undefined);
}
