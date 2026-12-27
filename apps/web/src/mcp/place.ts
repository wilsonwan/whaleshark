import {
  hubMcpPrefix,
  type HubState,
  type McpServer,
  type MethodName,
  type Params,
  type SharedMcp,
} from "@whaleshark/protocol";
import { useState } from "react";
import { useHubNow, type HubComputers } from "../hub";
import { inSentence, useMachines } from "../machines";
import { ready, useSourceState, type SourceMachine } from "../sessions";
import type { Directory } from "./source";

type Here = NonNullable<HubState["mcpHere"]>;

interface Computer {
  id: string;
  /** As it reads inside a sentence. */
  name: string;
}

/** A computer and the hub it uses, as far as MCP servers go. */
export interface HubPlace {
  computer: Computer;
  hub: Computer & {
    /** The connection of this app to the hub, if it has one. */
    connection?: string;
    directory?: Directory;
    /** Absent while the hub cannot be changed from this app. */
    shared?: readonly SharedMcp[];
  };
  isHub: boolean;
  /** The other computers that joined, as the hub says. */
  members: readonly Computer[];
  /** Why the MCP servers of the hub cannot be changed here, in a sentence. */
  problem?: string;
  /** The computer whose server is too old, when that is the problem. */
  outdated?: string;
  here?: Here;
  nameOf: (computer: string) => string;
  change: HubComputers["changeMcp"];
}

/** The hub of a connection's computer. Nothing without one, or while it is not known. */
export function useHubPlace(machine: string, name: string): HubPlace | undefined {
  const now = useHubNow();
  const { machines } = useMachines();
  const rows = useSourceState()?.machines;
  const id = machines.find((row) => row.id === machine)?.serverId;
  const own = id === undefined ? undefined : now?.picture.states.get(id);
  if (!now?.used || id === undefined || own?.hub !== now.used) return undefined;
  const { hub, picture, used } = now;
  const state = picture.states.get(used);
  const nameOf = (computer: string) => {
    const known = hub.nameOf(computer);
    if (known !== undefined) return inSentence(known);
    return state?.members?.find((one) => one.computer === computer)?.name ?? "another computer";
  };
  const connection = machines.find((row) => row.serverId === used && row.active)?.id;
  const directory = rows?.find((row) => row.id === connection)?.mcp;
  const isHub = id === used;
  const hubName = isHub ? inSentence(name) : nameOf(used);
  const outdated = state && [used, id].find((computer) => !picture.withMcp.has(computer));
  const problem = !state
    ? `This app is not connected to ${hubName}, which is the hub. Connect to it to change the MCP servers there.`
    : !picture.withMcp.has(used)
      ? `The server on ${hubName} is too old to run MCP servers on the hub.`
      : !picture.withMcp.has(id)
        ? `The server on ${inSentence(name)} is too old to use the MCP servers of the hub.`
        : undefined;
  return {
    computer: { id, name: inSentence(name) },
    hub: {
      id: used,
      name: hubName,
      ...(connection !== undefined && { connection }),
      ...(directory && { directory }),
      ...(!problem && state?.mcp && { shared: state.mcp }),
    },
    isHub,
    members: (state?.members ?? []).map(({ computer }) => ({
      id: computer,
      name: nameOf(computer),
    })),
    ...(problem !== undefined && { problem }),
    ...(outdated !== undefined && { outdated }),
    ...(own.mcpHere && { here: own.mcpHere }),
    nameOf,
    change: hub.changeMcp,
  };
}

export function useMcpHistory(machine: string) {
  const now = useHubNow();
  const { machines } = useMachines();
  const id = machines.find((row) => row.id === machine)?.serverId;
  if (!now || id === undefined) return undefined;
  const own = now.picture.states.get(id);
  const servers = own?.mcpBefore ?? [];
  return {
    before: servers,
    moved: own?.mcpHere?.moved ?? [],
    suppressed: own?.mcpHere?.suppressed ?? [],
    review: own?.mcpHere?.review ?? [],
    dismiss: async () => {
      for (const server of servers) {
        const answer = await now.hub.changeMcp(id, "hub.mcpKeep", { server });
        if ("message" in answer) return answer.message;
      }
      return undefined;
    },
  };
}

export interface HubRow {
  id: string;
  name: string;
  status: string;
  /** Switched off in the list of the hub, for every computer. */
  isOff: boolean;
  /** A server of this computer has or had the name that agents would see. */
  isTaken: boolean;
  shared?: SharedMcp;
  server?: McpServer;
}

/** The servers of the hub that this computer may use. Without the hub, as it last heard of them. */
export function hubRows({ computer, hub, here }: HubPlace, own: Directory): HubRow[] {
  const isTaken = (id: string, name: string) =>
    here?.servers.some((one) => one.id === id && one.taken) ||
    own.servers.some((one) => one.name === hubMcpPrefix + name);
  if (!hub.shared || !hub.directory)
    return (here?.servers ?? []).map(({ id, name, status }) => ({
      id,
      name,
      status,
      isOff: false,
      isTaken: isTaken(id, name),
    }));
  return hub.shared.flatMap((shared) => {
    const server = hub.directory?.servers.find(({ id }) => id === shared.server);
    const mayUse = shared.computers === null || shared.computers.includes(computer.id);
    if (!server || !mayUse) return [];
    const { id, name, status, enabled } = server;
    return [{ id, name, status, isOff: !enabled, isTaken: isTaken(id, name), shared, server }];
  });
}

export interface HubAdd {
  method: "hub.mcpAdd";
  params: Params<"hub.mcpAdd">;
}

type McpChange = Extract<MethodName, `hub.mcp${string}`>;

/** One change of the MCP servers on the hub at a time, with what went wrong. */
export function useHubChange({ change }: HubPlace) {
  const [isBusy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  async function send<M extends McpChange>(computer: string, method: M, params: Params<M>) {
    setBusy(true);
    setFailure("");
    const answer = await change(computer, method, params);
    setBusy(false);
    if ("result" in answer) return answer.result;
    setFailure(answer.message);
    return undefined;
  }
  return { isBusy, failure, send };
}

export interface LocalAdd {
  method: "local";
  computer: SourceMachine;
  params: Params<"mcp.add">;
}

export function online(row: SourceMachine) {
  return row.active && row.mcp && ready(row.connection);
}
