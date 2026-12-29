import { ChevronRight, Plus } from "lucide-react";
import { useState } from "react";
import { counted } from "../links";
import { showView } from "../history";
import { newMachine } from "../new-session";
import { useSourceState } from "../sessions";
import { PageHeader } from "../shell";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Row } from "../ui/Row";
import { MissionIcon } from "./Icon";
import { NewMission } from "./NewMission";
import { useMissions, type ListedMission } from "./use";
import { progressWords, stateOf } from "./words";

/** Every project there is, and the way to a new one. */
export function MissionsPage() {
  const { active, archived, machines } = useMissions();
  const [creating, setCreating] = useState<string>();
  const [chosen, choose] = useState<string>();
  const [open, setOpen] = useState(false);
  const known = useSourceState()?.machines ?? [];
  const nameOf = (machine: string) =>
    known.length > 1 ? known.find(({ id }) => id === machine)?.name : undefined;
  const list = (missions: readonly ListedMission[]) => (
    <div className="flex flex-col">
      {missions.map((mission) => (
        <MissionLine
          key={`${mission.machine}/${mission.id}`}
          mission={mission}
          machine={nameOf(mission.machine)}
        />
      ))}
    </div>
  );
  const create = (
    <Button
      variant="primary"
      icon={<Plus />}
      disabled={!machines.length}
      onClick={() => {
        setCreating(
          [chosen, newMachine(), machines[0]].find(
            (id) => id !== undefined && machines.includes(id),
          ),
        );
      }}
    >
      New project
    </Button>
  );
  return (
    <section aria-label="Projects" className="min-h-0 flex-1 overflow-y-auto">
      {active.length > 0 && <PageHeader>{create}</PageHeader>}
      <div data-column className="mx-auto flex w-full max-w-[712px] flex-col gap-4 px-5 pt-3 pb-12">
        {active.length > 0 ? (
          list(active)
        ) : (
          <div className="flex flex-col items-start gap-3">
            <h2 className="text-heading font-semibold">Give away a stream of work</h2>
            <p className="max-w-140 text-muted">
              Say what the goal is. A coordinator splits the work, gives each part to a session of
              its own, follows them, and comes to you only when it needs you.
            </p>
            {create}
          </div>
        )}
        {archived.length > 0 && (
          <>
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
              className="flex min-h-7 w-fit items-center gap-2 rounded-row px-2.5 text-small text-muted hover:bg-hover hover:text-primary"
            >
              {counted(archived.length, "archived project")}
              <ChevronRight
                aria-hidden
                className={cx("size-3.5 transition-[rotate]", open && "rotate-90")}
              />
            </button>
            {open && list(archived)}
          </>
        )}
      </div>
      {creating !== undefined && (
        <NewMission
          machine={creating}
          machines={machines}
          onComputer={(id) => {
            choose(id);
            setCreating(id);
          }}
          onClose={() => setCreating(undefined)}
        />
      )}
    </section>
  );
}

function MissionLine({
  mission,
  machine,
}: {
  mission: ListedMission;
  machine: string | undefined;
}) {
  const { data, id } = mission;
  return (
    <Row
      icon={<MissionIcon icon={data.icon} color={data.color} />}
      title={data.title}
      detail={[stateOf(mission) ?? progressWords(data), machine].filter(Boolean).join(" · ")}
      end={
        data.needsYou > 0 && (
          <span className="text-small text-highlight-icon">{data.needsYou} for you</span>
        )
      }
      onClick={() => showView({ kind: "mission", machine: mission.machine, id })}
    />
  );
}
