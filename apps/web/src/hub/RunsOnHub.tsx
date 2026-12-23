import { hubMcpPrefix } from "@whaleshark/protocol";
import { useMachines, useSessionMachine } from "../machines";
import { useHubNow } from "./context";

/** Whether an agent names a tool of this server. Each agent joins the two names in its own way. */
export const isToolOf = (tool: string, server: string) =>
  [`mcp__${server}__`, `${server}__`, `${server}.`, `${server}/`, `${server}:`].some((start) =>
    tool.startsWith(start),
  );

/** Says that a tool an agent asks for belongs to an MCP server on the hub. */
export function RunsOnHub({ tool }: { tool: string }) {
  const machine = useSessionMachine();
  const { machines } = useMachines();
  const now = useHubNow();
  const id = machines.find((row) => row.id === machine)?.serverId;
  const here = id === undefined ? undefined : now?.picture.states.get(id)?.mcpHere;
  const server = here?.servers.find(
    ({ name, taken }) => !taken && isToolOf(tool, hubMcpPrefix + name),
  );
  if (!now?.used || !server) return null;
  const hub = now.hub.nameOf(now.used);
  return (
    <p className="text-small text-muted wrap-anywhere">
      The MCP server {hubMcpPrefix}
      {server.name} runs on the hub{hub === undefined ? "" : `, ${hub}`}. It gets what is below.
    </p>
  );
}
