import { programs } from "./program.ts";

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
