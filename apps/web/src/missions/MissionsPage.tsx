import { Plus } from "lucide-react";
import { useRef, useState } from "react";
import { newMachine } from "../new-session";
import { useMinuteClock, useSourceState } from "../sessions";
import { PageHeader } from "../shell";
import { Button } from "../ui/Button";
import { cardOrder, isNamedLike } from "./arrange";
import { changeListView, useListView } from "./list-view";
import { ListViewMenu } from "./ListViewMenu";
import { NewMission } from "./NewMission";
import { NoProjects } from "./NoProjects";
import { ProjectCard } from "./ProjectCard";
import { ProjectSearch } from "./ProjectSearch";
import { useProjects } from "./use";
import { useHeld } from "./use-held";
import { useListActs } from "./use-list-acts";
import { cardWords } from "./words";

/** Every project there is, and the way to a new one. */
export function MissionsPage() {
  const { projects, machines } = useProjects();
  const [creating, setCreating] = useState<string>();
  const [chosen, choose] = useState<string>();
  const [text, setText] = useState("");
  const [isSearching, setSearching] = useState(false);
  const { archived } = useListView();
  const hasArchived = projects.some(({ data }) => data.archivedAt !== null);
  const create = (className?: string, isInHeader = false) => (
    <Button
      variant="primary"
      icon={<Plus />}
      className={className}
      disabled={!machines.length}
      onClick={() => {
        setCreating(
          [chosen, newMachine(), machines[0]].find(
            (id) => id !== undefined && machines.includes(id),
          ),
        );
      }}
    >
      <span className={isInHeader ? "@max-[25em]:sr-only" : undefined}>New project</span>
    </Button>
  );
  return (
    <section aria-label="Projects" className="min-h-0 flex-1 overflow-y-auto">
      {projects.length > 0 && (
        <PageHeader>
          <ProjectSearch
            text={text}
            onChange={setText}
            isOpen={isSearching}
            setOpen={setSearching}
          />
          <ListViewMenu hasArchived={hasArchived} />
          {create(isSearching ? "@max-2xl:hidden" : undefined, true)}
        </PageHeader>
      )}
      <div data-column className="mx-auto flex w-full max-w-240 flex-col gap-4 px-5 pt-3 pb-12">
        {!projects.length ? (
          <NoProjects>{create()}</NoProjects>
        ) : !archived && projects.every(({ data }) => data.archivedAt !== null) ? (
          <div className="flex flex-col items-start gap-3">
            <p role="status" className="text-muted">
              Every project is archived.
            </p>
            <Button size="small" onClick={() => changeListView({ archived: true })}>
              Show archived projects
            </Button>
          </div>
        ) : (
          <Cards projects={projects} text={text} />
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

function Cards({
  projects,
  text,
}: {
  projects: ReturnType<typeof useProjects>["projects"];
  text: string;
}) {
  const view = useListView();
  const now = useMinuteClock();
  const root = useRef<HTMLDivElement>(null);
  const known = useSourceState()?.machines ?? [];
  const byKey = new Map(projects.map((project) => [project.key, project]));
  const letGo = useRef<(key: string, control: string) => void>(undefined);
  const acts = useListActs({
    projects,
    root,
    fallback: () => root.current?.querySelector<HTMLElement>('[data-control="open"]'),
    onPinByKey: (key, control) => letGo.current?.(key, control),
  });
  const held = useHeld(
    cardOrder(projects, view),
    acts.menu !== undefined || acts.renaming !== undefined,
    root,
    ({ key, control }) => acts.find(key, control as "open") ?? acts.find(key, "open"),
  );
  letGo.current = held.letGo;
  const { pinned, others } = held.order;
  const groups = [
    { name: "Pinned", keys: pinned },
    { name: pinned.length ? "More projects" : undefined, keys: others },
  ]
    .map(({ name, keys }) => ({
      name,
      keys: keys.filter((key) => isNamedLike(byKey.get(key)!.data.title, text)),
    }))
    .filter(({ keys }) => keys.length);
  return (
    <div ref={root} onPointerMove={held.onPointerMove} className="@container flex flex-col gap-5">
      {!groups.length && (
        <p role="status" className="text-muted">
          No project has a name like that.
        </p>
      )}
      {groups.map(({ name, keys }) => (
        <section key={name ?? ""} aria-label={name} className="flex flex-col gap-2">
          {name && <h2 className="text-small font-medium text-muted">{name}</h2>}
          <ul className="grid gap-3 @min-[640px]:grid-cols-2">
            {keys.map((key) => {
              const project = byKey.get(key)!;
              const { data, machine, unread, coordinator, isAway, isBusy } = project;
              const computer =
                known.length > 1 ? known.find(({ id }) => id === machine)?.name : undefined;
              return (
                <ProjectCard
                  key={key}
                  id={key}
                  title={data.title}
                  icon={data.icon}
                  color={data.color}
                  words={cardWords(project, { sort: view.sort, now, computer })}
                  isPinned={project.pinnedAt !== null}
                  isUnread={unread}
                  isArchived={data.archivedAt !== null}
                  canPin={!!coordinator && !isAway && !isBusy}
                  isMenuOpen={acts.menu === key}
                  isRenaming={acts.renaming === key}
                  failure={acts.failure?.key === key ? acts.failure.text : ""}
                  handlers={acts.handlers}
                />
              );
            })}
          </ul>
        </section>
      ))}
      {acts.layers}
    </div>
  );
}
