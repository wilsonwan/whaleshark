import type { View } from "../history";
import { MissionIcon } from "./Icon";
import { useMission } from "./use";

export function MissionTitle({ view }: { view: Extract<View, { kind: "mission" }> }) {
  const data = useMission(view.id)?.row.data;
  if (!data) return "Project";
  return (
    <span className="flex min-w-0 items-center gap-2">
      <MissionIcon icon={data.icon} />
      <span className="min-w-0 truncate">{data.title}</span>
    </span>
  );
}
