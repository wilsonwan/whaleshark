import { Button } from "@base-ui/react/button";
import { Anvil, CalendarClock, type LucideIcon } from "lucide-react";
import { commandById, runCommand } from "../commands/registry";
import type { ReactNode } from "react";
import { useReviewCount } from "../forge";
import type { View } from "../history";
import { cx, openInSidebar } from "../ui/classes";
import { Dot } from "../sessions";
import { runWords, useOpenRuns } from "../schedules";
import { comingSoon } from "./coming-soon";
import { useSidebarEntries, type SidebarEntryId } from "./sidebar-entries";

export const sidebarEntryLooks: Record<
  SidebarEntryId,
  { name: string; icon: LucideIcon; command: string; shows: (view: View) => boolean }
> = {
  forge: {
    name: "Forge",
    icon: Anvil,
    command: "forge.open",
    shows: (view) => view.kind === "forge",
  },
  bots: {
    ...comingSoon.bots,
    command: "bots.open",
    shows: (view) => view.kind === "coming-soon" && view.feature === "bots",
  },
  automations: {
    name: "Automations",
    icon: CalendarClock,
    command: "schedules.open",
    shows: (view) => view.kind === "schedules",
  },
};

export function SidebarNavigation({ view }: { view: View }) {
  const { run, inOne } = useOpenRuns(view);
  const waits = run?.state === "needs-you";
  const entries = useSidebarEntries().filter(
    ({ id, shown }) => shown || (id === "automations" && waits),
  );
  if (!entries.length) return null;
  return (
    <nav aria-label="Pages" className="mx-(--sidebar-inset) mb-2 flex shrink-0 flex-col gap-0.5">
      {entries.map(({ id }) =>
        id === "forge" ? (
          <ForgeEntry key={id} view={view} />
        ) : id === "automations" ? (
          <Entry
            key={id}
            id={id}
            view={view}
            open={inOne}
            says={run && runWords[run.state]}
            end={run && <Dot look={waits ? "asks" : "working"} />}
          />
        ) : (
          <Entry key={id} id={id} view={view} />
        ),
      )}
    </nav>
  );
}

function ForgeEntry({ view }: { view: View }) {
  const count = useReviewCount();
  const waiting = count
    ? `${count} ${count === 1 ? "pull request waits" : "pull requests wait"} for your review`
    : undefined;
  return (
    <Entry
      id="forge"
      view={view}
      says={waiting}
      end={waiting && <span className="text-meta">{count}</span>}
    />
  );
}

function Entry({
  id,
  view,
  open = sidebarEntryLooks[id].shows(view),
  says,
  end,
}: {
  id: SidebarEntryId;
  view: View;
  open?: boolean;
  /** What `end` shows, in words. */
  says?: string;
  end?: ReactNode;
}) {
  const { name, icon: Icon, command } = sidebarEntryLooks[id];
  return (
    <Button
      aria-current={open ? "page" : undefined}
      aria-description={says}
      title={says}
      className={cx(
        "flex h-(--sidebar-row) shrink-0 items-center gap-(--sidebar-gap) rounded-(--sidebar-radius) px-(--sidebar-pad) text-small transition-colors",
        open ? openInSidebar + " text-primary" : "text-muted hover:bg-hover hover:text-primary",
      )}
      onClick={() => runCommand(commandById(command))}
    >
      <Icon aria-hidden className="size-(--sidebar-icon) shrink-0" />
      {name}
      {end && (
        <span aria-hidden className="ml-auto flex">
          {end}
        </span>
      )}
    </Button>
  );
}
