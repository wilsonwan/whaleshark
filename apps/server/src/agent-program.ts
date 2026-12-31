import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { hostPathKind } from "@whaleshark/protocol";
import type { AgentEnvironment } from "./agent-environment.ts";
import { programs, type Programs } from "./program.ts";

/** The absolute entries of a `PATH` value, in order. */
export function pathFolders(path: string | undefined): string[] {
  return programs.folders({ PATH: path });
}

/** Returns the path as installed, without resolving symbolic links. */
export function findProgram(
  name: string,
  folders: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
) {
  return programs.find(name, env, "agent", folders);
}

export function findOnPath(name: string, env: NodeJS.ProcessEnv, after: readonly string[] = []) {
  return findProgram(name, [...programs.folders(env), ...after], env);
}

export function localWindowsFolder(folder: string | undefined): folder is string {
  return !!folder && hostPathKind(folder) === "drive" && !/[%";\r\n\0]/.test(folder);
}

export function findAgentProgram(
  name: string,
  env: AgentEnvironment,
  system = programs,
  extra: readonly string[] = [],
) {
  const folders = system.folders(env);
  const path = system.windows ? win32 : posix;
  const home = agentHome(env, system);
  if (home) folders.push(path.join(home, ".local", "bin"));
  if (system.windows) {
    const roaming = system.variable(env, "APPDATA");
    const local = system.variable(env, "LOCALAPPDATA");
    if (localWindowsFolder(roaming)) folders.push(win32.join(roaming, "npm"));
    if (localWindowsFolder(local)) {
      folders.push(win32.join(local, "pnpm"), win32.join(local, "Microsoft", "WinGet", "Links"));
    }
    if (home) folders.push(win32.join(home, ".bun", "bin"), win32.join(home, "scoop", "shims"));
  }
  if (home && name === "pi") folders.push(path.join(home, ".pi", "agent", "bin"));
  if (home && name === "opencode") folders.push(path.join(home, ".opencode", "bin"));
  folders.push(...extra);
  const command = system.find(
    name,
    env,
    "agent",
    system.windows ? folders.filter(localWindowsFolder) : folders,
  );
  return command ? { command, args: [] } : undefined;
}

function agentHome(env: AgentEnvironment, system: Programs) {
  const home = system.variable(env, "HOME");
  if (!system.windows) return home && posix.isAbsolute(home) ? home : homedir();
  if (localWindowsFolder(home)) return home;
  const profile = system.variable(env, "USERPROFILE");
  return localWindowsFolder(profile) ? profile : undefined;
}

export function localWindowsFolder(folder: string | undefined): folder is string {
  return !!folder && hostPathKind(folder) === "drive" && !/[%";\r\n\0]/.test(folder);
}

export function findAgentProgram(
  name: string,
  env: AgentEnvironment,
  system = programs,
  extra: readonly string[] = [],
) {
  const folders = system.folders(env);
  const path = system.windows ? win32 : posix;
  const home = agentHome(env, system);
  if (home) folders.push(path.join(home, ".local", "bin"));
  if (system.windows) {
    const roaming = system.variable(env, "APPDATA");
    const local = system.variable(env, "LOCALAPPDATA");
    if (localWindowsFolder(roaming)) folders.push(win32.join(roaming, "npm"));
    if (localWindowsFolder(local)) {
      folders.push(win32.join(local, "pnpm"), win32.join(local, "Microsoft", "WinGet", "Links"));
    }
    if (home) folders.push(win32.join(home, ".bun", "bin"), win32.join(home, "scoop", "shims"));
  }
  if (home && name === "pi") folders.push(path.join(home, ".pi", "agent", "bin"));
  if (home && name === "opencode") folders.push(path.join(home, ".opencode", "bin"));
  folders.push(...extra);
  const command = system.find(
    name,
    env,
    "agent",
    system.windows ? folders.filter(localWindowsFolder) : folders,
  );
  return command ? { command, args: [] } : undefined;
}

function agentHome(env: AgentEnvironment, system: Programs) {
  const home = system.variable(env, "HOME");
  if (!system.windows) return home && posix.isAbsolute(home) ? home : homedir();
  if (localWindowsFolder(home)) return home;
  const profile = system.variable(env, "USERPROFILE");
  return localWindowsFolder(profile) ? profile : undefined;
}
