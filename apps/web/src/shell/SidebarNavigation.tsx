import { Button } from "@base-ui/react/button";
import { Anvil, CalendarClock, type LucideIcon } from "lucide-react";
import { commandById, runCommand } from "../commands/registry";
import { comingSoon } from "./coming-soon";
import { useSidebarEntries, type SidebarEntryId } from "./sidebar-entries";

export const sidebarEntryLooks: Record<
  SidebarEntryId,
  { name: string; icon: LucideIcon; command: string }
> = {
  forge: { name: "Forge", icon: Anvil, command: "forge.open" },
  bots: { ...comingSoon.bots, command: "bots.open" },
  automations: { name: "Automations", icon: CalendarClock, command: "schedules.open" },
};

export function SidebarNavigation() {
  const entries = useSidebarEntries().filter((entry) => entry.shown);
  if (!entries.length) return null;
  return (
    <nav aria-label="Pages" className="mx-3 mb-2 flex shrink-0 flex-col gap-0.5">
      {entries.map(({ id }) => {
        const { name, icon: Icon, command } = sidebarEntryLooks[id];
        return (
          <Button
            key={id}
            className="flex h-7 shrink-0 items-center gap-2 rounded-md px-2 text-small hover:bg-hover"
            onClick={() => runCommand(commandById(command))}
          >
            <Icon aria-hidden className="size-3.5 stroke-[1.75]" />
            {name}
          </Button>
        );
      })}
    </nav>
  );
}
