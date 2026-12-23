import { maxHubMembers } from "@whaleshark/protocol";
import type { Socket } from "node:net";
import { appStream } from "../browser/streams";
import type { ServerConnection } from "../server-connection";
import type { AskpassServer, Lead } from "./askpass-server";
import { isServerId } from "./entry";

/** The connection to the hub, and the ids of the servers that it leads to now. */
interface Way {
  hub: string;
  computers: readonly string[];
}

function readWay(value: unknown): Way | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { hub, computers } = value as Record<string, unknown>;
  if (typeof hub !== "string" || !Array.isArray(computers) || computers.length > maxHubMembers)
    return undefined;
  return { hub, computers: computers.filter(isServerId) };
}

export interface HubWaysOptions {
  connection: (machine: string) => Pick<ServerConnection, "openComputer"> | undefined;
  prompts: Pick<AskpassServer, "lead">;
  log: (line: string) => void;
}

/** The ways through the hub to computers, for an `ssh` that cannot reach them itself. */
export class HubWays {
  readonly #options: HubWaysOptions;
  #way: Way | undefined;
  /** The computers that the hub leads to, or led to when it was last connected. */
  ledTo: readonly string[] = [];

  constructor(options: HubWaysOptions) {
    this.#options = options;
  }

  /** Returns the computers that the hub did not lead to before. Streams that are open stay. */
  use(value: unknown): readonly string[] {
    const before = this.#way;
    this.#way = readWay(value);
    if (!this.#way) this.ledTo = [];
    else if (this.#way.computers.length) this.ledTo = this.#way.computers;
    const known = this.#way?.hub === before?.hub ? (before?.computers ?? []) : [];
    return this.#way?.computers.filter((one) => !known.includes(one)) ?? [];
  }

  leadsTo(computer: string | undefined): computer is string {
    return computer !== undefined && this.#opener(computer) !== undefined;
  }

  /** A way for one `ssh`, or undefined when there is none now. */
  open(computer: string): Lead | undefined {
    return this.leadsTo(computer)
      ? this.#options.prompts.lead((socket) => this.#lead(computer, socket))
      : undefined;
  }

  #opener(computer: string) {
    const { hub, computers = [] } = this.#way ?? {};
    if (hub === undefined || !computers.includes(computer)) return undefined;
    return this.#options.connection(hub)?.openComputer;
  }

  #lead(computer: string, socket: Socket): void {
    const open = this.#opener(computer);
    if (!open) return void socket.destroy();
    const { signal } = new AbortController();
    void appStream((endpoint) => open(computer, endpoint), {
      socket,
      signal,
      current: () => !socket.destroyed,
      report: (status) => {
        if (status === "ok") return;
        this.#options.log(`The hub did not lead to the computer ${computer}: ${status}`);
        socket.destroy();
      },
    });
  }
}
