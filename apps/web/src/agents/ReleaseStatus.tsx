import { ArrowUp } from "lucide-react";
import { checkAgentUpdatesNow, listModels, useAgentList } from "../new-session";
import type { Agent, SessionSource } from "../sessions";
import { useScope } from "../settings";
import { Button } from "../ui/Button";

export function UpdateMark() {
  return (
    <ArrowUp role="img" aria-label="Update available" className="inline size-3.5 text-accent" />
  );
}

export async function checkAgents(source: SessionSource, agents: readonly Agent[]) {
  const inspections = agents
    .filter((agent) => agent.acp)
    .map((agent) => listModels(source, agent.id, "now"));
  if (inspections.length) await Promise.all(inspections);
  checkAgentUpdatesNow(source);
}

export function ReleaseStatus({
  source,
  name,
  enabled,
  button,
}: {
  source: SessionSource;
  name?: string;
  enabled: boolean;
  button: boolean;
}) {
  const { list, check } = useAgentList(source);
  const { several } = useScope();
  const agents = list.status === "listed" ? list.agents : [];
  const releases = agents.flatMap((a) => (a.release ? [a.release] : []));
  const localChecks = several || agents.some((agent) => agent.acp);
  const last = releases.length
    ? new Date(Math.max(...releases.map((r) => r.checkedAt))).toLocaleString()
    : null;
  const unavailable = check === "unavailable" || releases.some((r) => r.latestVersion === null);
  const status = !enabled
    ? "Update checks are off."
    : check === "checking"
      ? "Checking for updates…"
      : [
          last && "Last checked " + last,
          unavailable ? "Update information unavailable." : !last && "No updates checked yet.",
        ]
          .filter(Boolean)
          .join(" · ");
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span role="status" className="text-small text-muted">
        {name && name + " · "}
        {status}
      </span>
      {button && (
        <Button
          disabled={(!enabled && !localChecks) || check === "checking"}
          onClick={() => void checkAgents(source, agents)}
        >
          Check again
        </Button>
      )}
    </div>
  );
}
