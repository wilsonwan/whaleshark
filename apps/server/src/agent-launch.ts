import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { agentLaunch, errorCode, hostPathKind, type AgentLaunch } from "@whaleshark/protocol";
import type { AgentEnvironment } from "./agent-environment.ts";
import { findAgentProgram } from "./agent-program.ts";
import { MethodError } from "./method-error.ts";
import { programs, type Programs } from "./program.ts";

type Locate = (
  env: AgentEnvironment,
  system?: Programs,
) => { command: string; args: readonly string[] } | undefined;

export class AgentLaunches {
  readonly #path: string;
  #saved: Record<string, AgentLaunch>;

  constructor(dataDir: string) {
    this.#path = join(dataDir, "agent-launch.json");
    this.#saved = existsSync(this.#path)
      ? z.record(z.string(), agentLaunch).parse(JSON.parse(readFileSync(this.#path, "utf8")))
      : {};
  }

  get(id: string): AgentLaunch {
    return this.#saved[id] ?? { command: null, args: [] };
  }

  set(id: string, launch: AgentLaunch, system: Programs) {
    const kind = launch.command && hostPathKind(launch.command);
    if (kind && kind !== (system.windows ? "drive" : "posix"))
      throw new MethodError(errorCode.invalidParams, "Use a path on this computer.");
    const before = this.get(id);
    if (
      before.command === launch.command &&
      JSON.stringify(before.args) === JSON.stringify(launch.args)
    )
      return false;
    const next = { ...this.#saved, [id]: launch };
    if (!launch.command && !launch.args.length) delete next[id];
    const partial = this.#path + "." + randomUUID();
    writeFileSync(partial, JSON.stringify(next), { mode: 0o600, flag: "wx", flush: true });
    renameSync(partial, this.#path);
    this.#saved = next;
    return true;
  }

  locate(id: string, automatic: Locate): Locate {
    return (env, system = programs) => {
      const { command, args } = this.get(id);
      if (!command) {
        const found = automatic(env, system);
        return found && { command: found.command, args: [...found.args, ...args] };
      }
      const kind = hostPathKind(command);
      const found = kind
        ? kind === (system.windows ? "drive" : "posix") && system.find(command, env, "terminal")
        : findAgentProgram(command, env, system)?.command;
      return found ? { command: found, args } : undefined;
    };
  }
}
