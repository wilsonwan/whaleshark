import { Button } from "@base-ui/react/button";
import { Anvil, CalendarClock, type LucideIcon } from "lucide-react";
import { commandById, runCommand } from "../commands/registry";
import { useReviewCount } from "../forge/review-count";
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
    <nav aria-label="Pages" className="mx-(--sidebar-inset) mb-2 flex shrink-0 flex-col gap-0.5">
      {entries.map(({ id }) =>
        id === "forge" ? <ForgeEntry key={id} /> : <Entry key={id} id={id} />,
      )}
    </nav>
  );
}

function ForgeEntry() {
  const count = useReviewCount();
  return <Entry id="forge" count={count ?? 0} />;
}

function Entry({ id, count = 0 }: { id: SidebarEntryId; count?: number }) {
  const { name, icon: Icon, command } = sidebarEntryLooks[id];
  const waiting =
    count > 0
      ? `${count} ${count === 1 ? "pull request waits" : "pull requests wait"} for your review`
      : undefined;
  return (
    <Button
      aria-description={waiting}
      title={waiting}
      className="flex h-(--sidebar-row) shrink-0 items-center gap-(--sidebar-gap) rounded-(--sidebar-radius) px-(--sidebar-pad) text-small hover:bg-hover"
      onClick={() => runCommand(commandById(command))}
    >
      <Icon aria-hidden className="size-(--sidebar-icon) shrink-0" />
      {name}
      {waiting && (
        <span
          aria-hidden
          className="ml-auto rounded-full bg-accent px-1.5 text-meta font-medium text-accent-fg"
        >
          {count}
        </span>
      )}
    </Button>
  );
}
