import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { DeviceHelperStatus } from "@whaleshark/protocol";
import { programs } from "../program.ts";
import type { Environment } from "./android-tools.ts";
import { videoProgram } from "./video-program.ts";
import { DeviceRefused } from "./platform.ts";

type Tool = DeviceHelperStatus["tools"][number];

async function command(path: string, args: string[], env: Environment) {
  const start = programs.start(path, args, env);
  const { stdout, stderr } = await promisify(execFile)(start.command, start.args, {
    ...start.options,
    env,
    timeout: 5000,
    maxBuffer: 65536,
    encoding: "utf8",
  });
  return stdout + "\n" + stderr;
}

export async function emulatorCommand(
  path: string,
  env: Environment,
  serial: string,
  args: string[],
) {
  const output = await command(path, ["-s", serial, "emu", ...args], env);
  if (/^KO\b/m.test(output) || !/^OK\s*$/m.test(output))
    throw new DeviceRefused("The emulator refused that setting. Try again.");
  return output;
}

export async function sdkTool(
  name: "adb" | "emulator",
  path: string | undefined,
  env: Environment,
  running: boolean,
): Promise<Tool> {
  const required = "30.0.0";
  if (!path) return { name, running, required, state: "missing" };
  const properties = await readFile(join(dirname(path), "source.properties"), "utf8").catch(
    () => "",
  );
  const version =
    /^Pkg.Revision\s*=\s*(\d+(?:\.\d+){1,3})/m.exec(properties)?.[1] ??
    /(?:^Version |Android emulator version )(\d+(?:\.\d+){1,3})/im.exec(
      await command(path, [name === "adb" ? "version" : "-version"], env).catch(() => ""),
    )?.[1];
  if (!version) return { name, running, required, state: "unknown" };
  return {
    name,
    running,
    required,
    installed: version,
    state: parseInt(version, 10) < parseInt(required, 10) ? "incompatible" : "ready",
  };
}

export async function videoTool(path: string | undefined, running: boolean): Promise<Tool> {
  const base = { name: "video" as const, running, required: videoProgram.version };
  if (!path) return { ...base, state: "missing" };
  try {
    const hash = createHash("sha256")
      .update(await readFile(path))
      .digest("hex");
    if (hash !== videoProgram.sha256) return { ...base, state: "incompatible" };
    return { ...base, state: "ready", installed: videoProgram.version };
  } catch (error) {
    return {
      ...base,
      state: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unknown",
    };
  }
}
