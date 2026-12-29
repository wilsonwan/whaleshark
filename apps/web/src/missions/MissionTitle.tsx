import { Archive } from "lucide-react";
import { useState, type ComponentProps } from "react";
import type { View } from "../history";
import { Popover } from "../ui/Popover";
import { Tooltip } from "../ui/Tooltip";
import { MissionIcon } from "./Icon";
import { LookFields } from "./LookFields";
import { useMission, type ShownMission } from "./use";

export function MissionTitle({ view }: { view: Extract<View, { kind: "mission" }> }) {
  const shown = useMission(view.id);
  if (!shown) return "Project";
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Icon key={view.id} shown={shown} />
      <span className="min-w-0 truncate">{shown.row.data.title}</span>
      {shown.row.data.archivedAt !== null && (
        <span className="flex shrink-0 items-center gap-1 text-small text-muted">
          <Archive aria-hidden className="size-3.5 stroke-[1.75]" />
          <span className="@max-[26rem]:sr-only">Archived</span>
        </span>
      )}
    </span>
  );
}

function Icon({ shown: { store, row, offline } }: { shown: ShownMission }) {
  const [open, setOpen] = useState(false);
  const { icon, color, archivedAt } = row.data;
  const picture = <MissionIcon icon={icon} color={color} />;
  if (offline || archivedAt !== null) return picture;
  return (
    <Popover
      label="Icon and colour"
      side="bottom"
      align="start"
      open={open}
      onOpenChange={setOpen}
      trigger={<IconTrigger>{picture}</IconTrigger>}
    >
      <LookFields store={store} row={row} />
    </Popover>
  );
}

const IconTrigger = (props: ComponentProps<"button">) => (
  <Tooltip content="Icon and colour">
    <button
      {...props}
      type="button"
      aria-label="Icon and colour"
      className="-m-1 flex rounded-mark p-1 hover:bg-hover"
    />
  </Tooltip>
);
