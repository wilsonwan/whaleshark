import type { Session } from "../sessions/model";
import { showToolsTab } from "../shell/tools-tab";
import { subagentCounts, useSubagents } from "./list";

export function subagentsSummary({ all, running, needsYou }: ReturnType<typeof subagentCounts>) {
  return [
    `${all} ${all === 1 ? "subagent" : "subagents"}`,
    running > 0 && `${running} running`,
    needsYou > 0 && `${needsYou} ${needsYou === 1 ? "needs" : "need"} you`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function SubagentsSummary({ session }: { session: Session }) {
  const counts = subagentCounts(useSubagents(session));
  if (counts.all === 0) return null;
  return (
    <button
      type="button"
      onClick={() => showToolsTab("subagents")}
      className="mb-1 self-start rounded-row px-1.5 py-0.5 text-small text-muted hover:bg-hover hover:text-primary"
    >
      {subagentsSummary(counts)}
    </button>
  );
}
