import { Button } from "@base-ui/react/button";
import { Waypoints } from "lucide-react";
import type { ReactNode } from "react";
import { showView, type View } from "../history";
import { Dot, families, ownerOf, useSourceState } from "../sessions";
import { cx, openInSidebar } from "../ui/classes";
import { MissionIcon } from "./Icon";
import { useMissions } from "./use";

/** So many projects stand in the sidebar. One that needs the person always does. */
const listed = 8;

/** The project a view shows, or that the session in it belongs to. */
function useShownMission(view: View) {
  const tree = families(useSourceState()?.sessions);
  if (view.kind === "mission") return `${view.machine}/${view.id}`;
  const session = view.kind === "session" ? tree.directory.get(view.id) : undefined;
  const owner = session && ownerOf(session, tree);
  return owner?.kind === "mission" ? `${owner.session.machine}/${owner.id}` : undefined;
}

export function useMissionsNeedPerson() {
  return useMissions().active.some(({ data }) => data.needsYou > 0);
}

export function SidebarMissions({ view }: { view: View }) {
  const { active, archived, machines } = useMissions();
  const shown = useShownMission(view);
  if (!machines.length && !active.length && !archived.length) return null;
  const rows = active.filter(({ data }, index) => index < listed || data.needsYou > 0);
  return (
    <nav
      aria-label="Projects"
      className="mx-(--sidebar-inset) mb-0.5 flex max-h-[40%] shrink-0 flex-col overflow-y-auto"
    >
      <Entry open={view.kind === "missions"} onOpen={() => showView({ kind: "missions" })}>
        <Waypoints aria-hidden className="size-(--sidebar-icon) shrink-0" />
        Projects
      </Entry>
      {rows.map(({ machine, id, data }) => (
        <Entry
          key={`${machine}/${id}`}
          open={shown === `${machine}/${id}`}
          says={data.needsYou ? "Needs you" : undefined}
          onOpen={() => showView({ kind: "mission", machine, id })}
        >
          <MissionIcon icon={data.icon} color={data.color} />
          <span className="min-w-0 truncate">{data.title}</span>
          {data.needsYou > 0 && (
            <span aria-hidden className="ml-auto flex">
              <Dot look="asks" />
            </span>
          )}
        </Entry>
      ))}
    </nav>
  );
}

function Entry({
  open,
  says,
  onOpen,
  children,
}: {
  open: boolean;
  says?: string | undefined;
  onOpen: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      aria-current={open ? "page" : undefined}
      aria-description={says}
      title={says}
      className={cx(
        "flex h-(--sidebar-row) min-w-0 shrink-0 items-center gap-(--sidebar-gap) rounded-(--sidebar-radius) px-(--sidebar-pad) text-left text-small transition-colors",
        open ? openInSidebar + " text-primary" : "text-muted hover:bg-hover hover:text-primary",
      )}
      onClick={onOpen}
    >
      {children}
    </Button>
  );
}
