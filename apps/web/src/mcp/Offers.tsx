import { useState } from "react";
import { maxMcpSwitches, type McpServer, type McpSwitch } from "@whaleshark/protocol";
import type { Agent } from "../sessions/data";
import type { Project } from "../sessions/model";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Switch } from "../ui/Switch";
import { Text } from "./Review";
import type { Change } from "./source";

export interface Offer {
  title: string;
  change: Extract<Change, { method: "mcp.setSwitch" | "mcp.update" }>;
}
const choices = [
  { value: "default", label: "Default" },
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
] as const;
export function eligible(enabled: boolean, project?: boolean, agent?: boolean) {
  if (project === false || agent === false) return false;
  return enabled || project === true || agent === true;
}

export function Offers({
  server,
  switches,
  projects,
  agents,
  disabled,
  review,
}: {
  server: McpServer;
  switches: McpSwitch[];
  projects: readonly Project[];
  agents: readonly Agent[];
  disabled: (method: Change["method"]) => boolean;
  review: (offer: Offer) => void;
}) {
  const { id, name, enabled } = server;
  const [expanded, expand] = useState(false);
  const rows = switches.filter((s) => s.server === id);
  function control(scope: McpSwitch["scope"], item: Project | Agent) {
    const current = rows.find((s) => s.scope === scope && s.id === item.id);
    const incapable = "capabilities" in item && !item.capabilities.relayedServers;
    const label = scope + " " + item.name + " (" + item.id + ")";
    const full = !current && switches.length >= maxMcpSwitches;
    return (
      <div key={scope + item.id} className="flex flex-wrap items-center justify-between gap-2">
        <span>
          <Text value={item.name} />
          {"trust" in item && " · " + (item.trust ?? "Trust unknown")}
          {incapable && " · Cannot use relayed servers"}
        </span>
        <SegmentedControl
          aria-label={name + " for " + label}
          options={choices}
          disabled={disabled("mcp.setSwitch") || full || incapable}
          value={!current ? "default" : current.on ? "on" : "off"}
          onValueChange={(value) => {
            const on = value === "default" ? null : value === "on";
            if ((current?.on ?? null) === on) return;
            review({
              title: label + " → " + choices.find((c) => c.value === value)!.label,
              change: { method: "mcp.setSwitch", params: { server: id, scope, id: item.id, on } },
            });
          }}
        />
      </div>
    );
  }
  return (
    <>
      <Switch
        label={"Offer " + name + " to sessions by default"}
        checked={enabled}
        disabled={disabled("mcp.update")}
        onCheckedChange={(enabled) =>
          review({
            title: "Default → " + (enabled ? "On" : "Off"),
            change: { method: "mcp.update", params: { id, enabled } },
          })
        }
      />
      <details open={expanded} onToggle={(event) => expand(event.currentTarget.open)}>
        <summary className="cursor-pointer">Projects and agents · {rows.length} overrides</summary>
        {expanded && (
          <div className="mt-2 flex flex-col gap-2">
            <p>
              Off in either scope wins, then On, otherwise the default of this connection. These
              choices set eligibility only. Project trust, permission and agent checks still apply.
            </p>
            {switches.length >= maxMcpSwitches && (
              <p>1,000 overrides saved. Reset one to Default before adding another.</p>
            )}
            <strong>Projects</strong>
            {projects.map((p) => control("project", p))}
            <strong>Agents</strong>
            {agents.map((a) => control("agent", a))}
            {projects.length > 0 && agents.some((a) => a.capabilities.relayedServers) && (
              <details>
                <summary className="cursor-pointer">Eligible combinations</summary>
                {projects.map((p) => (
                  <p key={p.id}>
                    <Text value={p.name} /> ·{" "}
                    <Text
                      value={
                        agents
                          .filter(
                            (a) =>
                              a.capabilities.relayedServers &&
                              eligible(
                                enabled,
                                rows.find((r) => r.scope === "project" && r.id === p.id)?.on,
                                rows.find((r) => r.scope === "agent" && r.id === a.id)?.on,
                              ),
                          )
                          .map((a) => a.name)
                          .join(", ") || "None"
                      }
                    />
                  </p>
                ))}
              </details>
            )}
          </div>
        )}
      </details>
    </>
  );
}
