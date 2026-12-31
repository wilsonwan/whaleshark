import { programs } from "./program.ts";

export function sshEnvironment(env: NodeJS.ProcessEnv, system = programs) {
  const PATH = system.folders(env).join(system.windows ? ";" : ":");
  return system.environment(env, { PATH, LC_ALL: "C" });
}
