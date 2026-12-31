import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { posix, win32 } from "node:path";
import { programs } from "../program.ts";
import { adbPort } from "./adb.ts";

export type Environment = Readonly<Record<string, string | undefined>>;

const startMs = 15_000;

/** The folders in which an Android SDK may be, the ones that the person named first. */
export function sdkFolders(env: Environment, home: string, system = programs): string[] {
  const path = system.windows ? win32 : posix;
  return [
    system.variable(env, "ANDROID_HOME"),
    system.variable(env, "ANDROID_SDK_ROOT"),
    path.join(home, "Android", "Sdk"),
  ].filter((folder): folder is string => folder !== undefined && path.isAbsolute(folder));
}

export const clean = (text: string, limit: number) =>
  Array.from(text.replace(/[\p{Cc}\p{Cs}]/gu, "").trim())
    .slice(0, limit)
    .join("");

/** `ownSdk` is that of this server, which comes after everything of the person. */
export const findAdb = (env: Environment, home: string, ownSdk?: string, system = programs) =>
  findTool(env, home, "platform-tools", "adb", ownSdk, system);

export const findEmulator = (env: Environment, home: string, ownSdk?: string) =>
  findTool(env, home, "emulator", "emulator", ownSdk);

async function findTool(
  env: Environment,
  home: string,
  part: string,
  name: string,
  ownSdk: string | undefined,
  system = programs,
): Promise<string | undefined> {
  const append = system.windows ? win32.join : posix.join;
  const folders = [
    ...sdkFolders(env, home, system).map((folder) => append(folder, part)),
    ...system.folders(env),
    ...(ownSdk ? [append(ownSdk, part)] : []),
  ];
  if (system.windows) return system.find(name, env, "agent", folders);
  for (const folder of folders) {
    const path = posix.join(folder, name);
    const runs = await access(path, constants.X_OK).then(
      () => true,
      () => false,
    );
    if (runs) return path;
  }
  return undefined;
}

/** The port that the person's own adb uses. */
export function adbPortOf(env: Environment): number {
  const port = Number(env.ANDROID_ADB_SERVER_PORT);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : adbPort;
}

/** Starts adb's server, which goes on by itself. Rejects when that fails. */
export function startAdb(adb: string, env: Environment, system = programs): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = system.start(adb, ["start-server"], env);
    const child = spawn(start.command, start.args, {
      env,
      ...start.options,
      stdio: "ignore",
      timeout: startMs,
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error("adb's server did not start"));
    });
  });
}
