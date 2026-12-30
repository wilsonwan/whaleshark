import { agentVariable } from "./agent-programs.ts";
import {
  terminalLaunchVariable,
  terminalVariable,
  type HostTerminal,
} from "./terminals/host-protocol.ts";

export interface PortLaunch {
  session: string;
  source: "terminal" | "agent";
  terminal?: string;
  root: number;
  command?: boolean;
  shellExecutable?: string;
  mark: string;
}

/** Private marks inherited by programs at launch, including ones that later detach. */
export class PortLaunches {
  readonly #known = new Map<string, PortLaunch>();

  agent(session: string, root: number, value: string) {
    const mark = agentVariable + "=" + value;
    this.#known.set(mark, { session, root, mark, source: "agent" });
  }

  terminal(
    {
      target,
      id,
      command,
      shellExecutable,
    }: Pick<HostTerminal, "id" | "target" | "command" | "shellExecutable">,
    root: number,
    value: string,
  ) {
    if (!target.session) return;
    const mark = terminalLaunchVariable + "=" + value;
    this.#known.set(mark, {
      session: target.session,
      root,
      mark,
      source: "terminal",
      terminal: id,
      command: !!command,
      shellExecutable,
    });
  }

  identify(environment: string): PortLaunch | undefined {
    let found: PortLaunch | undefined;
    let terminal: string | undefined;
    for (const field of environment.split("\0")) {
      if (field.startsWith(terminalVariable + "=")) {
        if (terminal !== undefined) return;
        terminal = field.slice(terminalVariable.length + 1);
      }
      if (!field.startsWith(terminalLaunchVariable + "=") && !field.startsWith(agentVariable + "="))
        continue;
      if (found) return;
      found = this.#known.get(field);
      if (!found) return;
    }
    return found?.terminal === terminal ? found : undefined;
  }
}
