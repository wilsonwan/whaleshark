import { useRepository } from "../mcp/Repository";
import { directorySummary, machinePlace } from "../connection";
import { ConnectionIcon } from "../machines";
import { useSeveralMachines } from "../machines/several";
import { ProjectIcon } from "../projects/ProjectIcon";
import {
  BringingState,
  bringTo,
  changeable,
  ProjectComputers,
  useBringing,
  useComputers,
  wayToBring,
} from "../projects";
import { RemoveJoinedDialog, RemoveProjectDialog } from "../projects/RemoveProjectDialog";
import { Clones } from "../projects/Clones";
import { ProjectVariables } from "./ProjectVariables";
import { ProjectWorktrees } from "./ProjectWorktrees";
import { Ellipsis, FolderPlus } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { projectTrusts, trustNames, type ProjectTrust } from "../permissions";
import {
  failed,
  joinProjects,
  type Outcome,
  type JoinedProject,
  type Project,
  projectOn,
  SourceProvider,
  useSource,
  useSourceState,
} from "../sessions";
import { openAddProject, openWordList, revealed, useOverlays } from "../shell/overlays";
import { Button } from "../ui/Button";
import { Menu, MenuCheckboxItem, MenuItem, MenuSeparator } from "../ui/Menu";
import { Select } from "../ui/SearchSelect";
import { useSelectAction } from "../ui/useSelectAction";
import { DefaultProjectTrust } from "./MachineSetting";
import { ProjectsFolder } from "./ProjectsFolder";
import { chooseScope, ownScope, useScope } from "./scope";
import { SettingsGroup, SettingsPageBody } from "./SettingsGroup";

function sessionCount(count: number) {
  if (count === 0) return "No sessions";
  return count === 1 ? "1 session" : `${count} sessions`;
}

export const addProjectButtonMark = "data-add-project";

function AddProjectButton() {
  const machines = useSourceState()?.machines ?? [];
  const { chosen } = useScope();
  return (
    <Button
      {...{ [addProjectButtonMark]: "" }}
      icon={<FolderPlus />}
      onClick={() => openAddProject("projects", ownScope(chosen, machines))}
    >
      Add project…
    </Button>
  );
}

export function ProjectsPage() {
  const state = useSourceState();
  const source = useSource();
  const { reveal, revealSource } = useOverlays();
  const several = useSeveralMachines();
  const added = state?.machines.find((row) => row.id === revealSource?.machineId);
  const obsolete =
    !!revealSource?.machineId && (!added || source.forMachine?.(added.id) !== revealSource);
  const { chosen } = useScope();
  const projects = (state?.projects ?? [])
    .filter((project) => chosen === null || project.machine === chosen)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const all = joinProjects(state?.projects ?? []);
  const entries =
    several && chosen === null
      ? all.toSorted((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
      : null;
  const hidden = state?.projects.find(
    (project) => project.id === reveal && !projects.includes(project),
  )?.machine;
  const group = useRef<HTMLDivElement>(null);
  const shown = reveal !== null && projects.some((project) => project.id === reveal);

  useEffect(() => {
    if (obsolete) return revealed();
    if (hidden !== undefined) return chooseScope(hidden);
    if (!shown) return;
    const rows = group.current?.querySelectorAll<HTMLElement>("[data-project-id]") ?? [];
    const row = [...rows].find((candidate) =>
      candidate.dataset.projectId?.split(" ").includes(reveal!),
    );
    row?.scrollIntoView?.({ block: "nearest" });
    revealed();
  }, [shown, hidden, reveal, obsolete]);

  const counts = new Map<string, number>();
  for (const row of state?.sessions ?? [])
    if (row.archivedAt === null) counts.set(row.project, (counts.get(row.project) ?? 0) + 1);
  return (
    <SettingsPageBody>
      {source.forMachine ? (
        state?.machines
          .filter((machine) => machine.active)
          .map((machine) => {
            const target = source.forMachine!(machine.id);
            return (
              <SourceProvider key={target.routeKey} source={target}>
                <Clones />
              </SourceProvider>
            );
          })
      ) : (
        <Clones />
      )}
      <SettingsGroup title="New projects">
        <ProjectsFolder />
        <DefaultProjectTrust />
      </SettingsGroup>
      <div ref={group}>
        <SettingsGroup title="Projects" actions={<AddProjectButton />}>
          {projects.length === 0 && (
            <p className="px-3.5 py-1.5 text-small text-muted">No projects</p>
          )}
          {entries?.map((entry) => (
            <JoinedRow
              key={entry.id}
              entry={entry}
              sessions={entry.projects.reduce((sum, { id }) => sum + (counts.get(id) ?? 0), 0)}
              isAlone={!all.some((other) => other !== entry && isOfOneName(entry, other))}
              isRevealed={entry.projects.some(({ id }) => id === reveal)}
            />
          ))}
          {(entries ? [] : projects).map((project) => (
            <SourceProvider
              key={project.id}
              source={source.forMachine?.(project.machine) ?? source}
            >
              <ProjectRow
                project={project}
                sessions={counts.get(project.id) ?? 0}
                several={several}
              />
            </SourceProvider>
          ))}
          {projects.length > 0 && (
            <p className="px-3.5 py-1.5 text-small text-muted">
              Agents run what a trusted project brings along: its own settings, hooks and MCP
              servers.
            </p>
          )}
        </SettingsGroup>
      </div>
      {chosen !== null && <FromOtherComputers machine={chosen} entries={all} />}
    </SettingsPageBody>
  );
}

/** Whether two entries are kept apart only because the person said so. */
const isOfOneName = (a: JoinedProject, b: JoinedProject) =>
  a.sharedKey !== undefined && a.sharedKey === b.sharedKey;

/** A project with the computers it is on. What belongs to one computer opens below. */
function JoinedRow({
  entry,
  sessions,
  isAlone,
  isRevealed,
}: {
  entry: JoinedProject;
  sessions: number;
  isAlone: boolean;
  isRevealed: boolean;
}) {
  const root = useSource();
  const machines = useSourceState()?.machines;
  const computers = useComputers();
  const bringing = useBringing();
  const [isOpen, setOpen] = useState(isRevealed);
  if (isRevealed && !isOpen) setOpen(true);
  const [removing, setRemoving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { renaming, setRenaming, startRename, actions, menuFocus } = useRenaming();
  const id = useId();
  const on = computers.filter((computer) => projectOn(entry, computer.id));
  const key = wayToBring(entry)?.key;
  const coming = bringing.filter((one) => one.key === key);
  const stopped = coming.filter((one) => one.failure);
  const nameOf = (machine: string) => computers.find((one) => one.id === machine)?.name ?? machine;
  const onAll = async (
    act: (target: ReturnType<typeof changeable>[number]) => Promise<Outcome<void>>,
  ): Promise<Outcome<void>> => {
    const targets = changeable(root, machines, entry);
    if (!targets.length)
      return failed(`${on.map(({ name }) => name).join(" and ")} is not connected.`);
    const outcomes: Outcome<void>[] = await Promise.all(targets.map(act));
    return outcomes.find(({ ok }) => !ok) ?? outcomes[0]!;
  };
  const setApart = async (apart: boolean) => {
    const outcome = await onAll(({ project, source }) => source.setProjectApart(project.id, apart));
    setFailure(outcome.ok ? null : outcome.failure.message);
  };
  const isJoinedByName = entry.address === undefined && entry.projects.length > 1;
  return (
    <div data-project-id={entry.projects.map((project) => project.id).join(" ")}>
      <div className="flex items-center gap-4 px-3.5 py-1.5">
        <ProjectIcon project={entry.projects[0]!.id} name={entry.name} size="-mr-1 size-6" />
        {renaming ? (
          <div className="min-w-0 flex-1">
            <NameField
              name={entry.name}
              rename={(name) =>
                onAll(({ project, source }) => source.renameProject(project.id, name))
              }
              onDone={setRenaming}
            />
          </div>
        ) : (
          <button
            type="button"
            aria-expanded={isOpen}
            aria-controls={id}
            className="flex min-w-0 flex-1 flex-col rounded-row text-start"
            onClick={() => setOpen(!isOpen)}
          >
            <span className="max-w-full truncate text-ui font-medium">{entry.name}</span>
            <span className="max-w-full truncate text-small text-muted">
              {on.map(({ name }) => name).join(", ")}
              {coming.length > stopped.length &&
                ` · Coming to ${coming
                  .filter((one) => !one.failure)
                  .map((one) => nameOf(one.machine))
                  .join(", ")}`}
              {stopped.length > 0 && (
                <span className="text-error">
                  {` · Not added on ${stopped.map((one) => nameOf(one.machine)).join(", ")}`}
                </span>
              )}
            </span>
          </button>
        )}
        {sessions > 0 && (
          <span className="shrink-0 text-small text-muted">{sessionCount(sessions)}</span>
        )}
        <Menu
          align="end"
          {...menuFocus}
          trigger={
            <Button ref={actions} className="shrink-0" aria-label={`Actions for ${entry.name}`}>
              <Ellipsis className="size-4" />
            </Button>
          }
        >
          <MenuItem disabled={renaming} onClick={startRename}>
            Rename
          </MenuItem>
          {isJoinedByName && (
            <MenuItem onClick={() => void setApart(true)}>These are different projects</MenuItem>
          )}
          {entry.apart && !isAlone && (
            <MenuItem onClick={() => void setApart(false)}>These are the same project</MenuItem>
          )}
          <MenuSeparator />
          <MenuItem onClick={() => setRemoving(true)}>Remove project…</MenuItem>
        </Menu>
      </div>
      {failure !== null && (
        <p role="alert" className="px-3.5 pb-2.5 text-small text-error wrap-anywhere">
          {failure}
        </p>
      )}
      <div id={id} hidden={!isOpen} className="ps-8.5 pb-1.5">
        {isOpen && (
          <ProjectComputers
            entry={entry}
            row={(project) => <ProjectRow project={project} ofEntry />}
          />
        )}
      </div>
      {removing && <RemoveJoinedDialog entry={entry} onClose={() => setRemoving(false)} />}
    </div>
  );
}

/** What the person's other computers have and this one does not, to add here. */
function FromOtherComputers({
  machine,
  entries,
}: {
  machine: string;
  entries: readonly JoinedProject[];
}) {
  const computers = useComputers();
  const bringing = useBringing();
  const computer = computers.find(({ id }) => id === machine);
  const offered = entries.flatMap((entry) => {
    const way = projectOn(entry, machine) ? null : wayToBring(entry);
    return way
      ? [{ entry, coming: bringing.find((one) => one.machine === machine && one.key === way.key) }]
      : [];
  });
  const missing = offered.filter(({ coming }) => !coming);
  if (!computer || !offered.length) return null;
  return (
    <SettingsGroup
      title="On your other computers"
      actions={
        missing.length > 1 && (
          <Button
            onClick={() => {
              for (const { entry } of missing) bringTo([machine], entry);
            }}
          >
            Add all
          </Button>
        )
      }
    >
      <SourceProvider source={computer.source}>
        {offered.map(({ entry, coming }) => (
          <div key={entry.id} className="flex items-center gap-4 px-3.5 py-1.5">
            <ProjectIcon project={entry.projects[0]!.id} name={entry.name} size="-mr-1 size-6" />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-ui font-medium">{entry.name}</span>
              <span className="truncate text-small text-muted">
                {entry.address ??
                  entry.projects
                    .map((project) => computers.find(({ id }) => id === project.machine)?.name)
                    .join(", ")}
              </span>
            </div>
            {coming ? (
              <BringingState entry={coming} isReady={computer.isReady} />
            ) : (
              <Button aria-label={`Add ${entry.name}`} onClick={() => bringTo([machine], entry)}>
                Add
              </Button>
            )}
          </div>
        ))}
      </SourceProvider>
    </SettingsGroup>
  );
}

/** Lets a name be changed in its place, with the focus back on the menu it began in. */
function useRenaming() {
  const [renaming, setRenaming] = useState(false);
  const chosen = useRef(false);
  const actions = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useLayoutEffect(() => {
    if (renaming || !refocus.current) return;
    refocus.current = false;
    actions.current?.focus();
  }, [renaming]);
  return {
    renaming,
    actions,
    startRename: () => {
      chosen.current = true;
      setRenaming(true);
    },
    setRenaming: (focusBack: boolean) => {
      refocus.current = focusBack;
      setRenaming(false);
    },
    menuFocus: {
      onOpenChange: (open: boolean) => {
        if (open) chosen.current = false;
      },
      finalFocus: () => !chosen.current,
    },
  };
}

const trustItems = projectTrusts.map((trust) => ({ value: trust, label: trustNames[trust] }));

function ProjectRow({
  project,
  sessions = 0,
  several = false,
  ofEntry = false,
}: {
  project: Project;
  sessions?: number;
  several?: boolean;
  /** Whether it stands below its project, for one computer. */
  ofEntry?: boolean;
}) {
  const source = useSource();
  const machine = useSourceState()?.machines.find((row) => row.id === project.machine);
  const repository = useRepository(project, machine?.name ?? project.machine);
  const offline = !!machine && directorySummary(machine).tone !== "connected";
  const [worktrees, showWorktrees] = useState(false);
  const [variables, showVariables] = useState(false);
  const [removing, setRemoving] = useState(false);
  const { renaming, setRenaming, startRename, actions, menuFocus } = useRenaming();
  const [trustFailure, setTrustFailure] = useState<string | null>(null);
  const nameId = useId();
  return (
    <div data-project-id={ofEntry ? undefined : project.id} className="flex flex-col">
      <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1.5 px-3.5 py-1.5">
        {ofEntry ? (
          <ConnectionIcon machine={project.machine} className="size-4 text-muted" />
        ) : (
          <ProjectIcon project={project.id} name={project.name} size="-mr-1 size-6" />
        )}
        <div className="flex min-w-40 flex-1 flex-col">
          {renaming ? (
            <NameField
              name={project.name}
              rename={(name) => source.renameProject(project.id, name)}
              onDone={setRenaming}
            />
          ) : ofEntry ? (
            <span id={nameId} className="min-w-0 truncate text-ui">
              {machine?.name ?? project.machine}
              {machine && offline && (
                <span className="text-muted">{` · ${directorySummary(machine).text}`}</span>
              )}
            </span>
          ) : (
            <span id={nameId} className="min-w-0 truncate text-ui font-medium" title={project.name}>
              <span className="truncate">{project.name}</span>
              {machine && (several || offline) && (
                <span className="text-muted">
                  {" · "}
                  {machinePlace(machine)}
                </span>
              )}
            </span>
          )}
          <span className="min-w-0 truncate text-small text-muted">
            <span className="font-code text-code">{project.path}</span>
          </span>
        </div>
        <div className="flex items-center gap-4 max-[30rem]:gap-2">
          {sessions > 0 && (
            <span className="shrink-0 text-small text-muted">{sessionCount(sessions)}</span>
          )}
          {project.trust === null ? null : (
            <TrustSelect
              project={project.id}
              trust={project.trust}
              nameId={renaming ? undefined : nameId}
              onFailure={setTrustFailure}
            />
          )}
          <Menu
            align="end"
            {...menuFocus}
            trigger={
              <Button
                ref={actions}
                className="shrink-0"
                aria-label={
                  ofEntry && machine
                    ? `Actions for ${project.name} on ${machine.name}`
                    : `Actions for ${project.name}`
                }
              >
                <Ellipsis className="size-4" />
              </Button>
            }
          >
            {!ofEntry && (
              <MenuItem disabled={renaming} onClick={startRename}>
                Rename
              </MenuItem>
            )}
            <MenuItem onClick={() => openWordList(project.machine, project.id, source.routeKey)}>
              Word list
            </MenuItem>
            <MenuCheckboxItem closeOnClick checked={worktrees} onCheckedChange={showWorktrees}>
              Worktrees
            </MenuCheckboxItem>
            <MenuCheckboxItem closeOnClick checked={variables} onCheckedChange={showVariables}>
              Variables
            </MenuCheckboxItem>
            <MenuCheckboxItem
              closeOnClick
              aria-label={repository.label}
              checked={repository.shown}
              onCheckedChange={repository.toggle}
            >
              MCP file in this repository
            </MenuCheckboxItem>
            <MenuSeparator />
            <MenuItem onClick={() => setRemoving(true)}>
              {ofEntry ? "Remove here…" : "Remove project…"}
            </MenuItem>
          </Menu>
        </div>
      </div>
      {removing && <RemoveProjectDialog project={project} onClose={() => setRemoving(false)} />}
      {worktrees && <ProjectWorktrees project={project.id} />}
      {variables && <ProjectVariables project={project} offline={offline} />}
      {repository.panel}
      {trustFailure ? (
        <p role="alert" className="px-3.5 pb-2.5 text-small text-error wrap-anywhere">
          {trustFailure}
        </p>
      ) : null}
    </div>
  );
}

function TrustSelect({
  project,
  trust,
  nameId,
  onFailure,
}: {
  project: string;
  trust: ProjectTrust;
  nameId: string | undefined;
  onFailure: (message: string | null) => void;
}) {
  const source = useSource();
  const { busy, wrapper, run } = useSelectAction();
  return (
    <div ref={wrapper} className="@container w-32 shrink-0">
      <Select
        aria-label="Trust"
        aria-describedby={nameId}
        aria-busy={busy || undefined}
        items={trustItems}
        value={trust}
        disabled={busy}
        onValueChange={(next) => {
          onFailure(null);
          void run(() => source.setProjectTrust(project, next)).then((outcome) => {
            if (!outcome.ok) onFailure(outcome.failure.message);
          });
        }}
      />
    </div>
  );
}

function NameField({
  name,
  rename,
  onDone,
}: {
  name: string;
  rename: (name: string) => Promise<Outcome<void>>;
  onDone: (focusBack: boolean) => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const failureId = useId();
  const [failure, setFailure] = useState<string | null>(null);
  const busy = useRef(false);
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);

  const focusStayed = () => {
    const active = document.activeElement;
    return active === null || active === document.body || active === field.current;
  };

  async function save(leaving: boolean) {
    if (busy.current) return;
    const text = (field.current?.value ?? "").trim();
    if (text === "" || text === name) {
      busy.current = true;
      onDone(!leaving);
      return;
    }
    busy.current = true;
    const outcome = await rename(text);
    if (outcome.ok) {
      onDone(!leaving && focusStayed());
      return;
    }
    busy.current = false;
    setFailure(outcome.failure.message);
  }

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <input
        ref={field}
        aria-label="Project name"
        aria-describedby={failure === null ? undefined : failureId}
        defaultValue={name}
        onChange={() => setFailure(null)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void save(false);
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            busy.current = true;
            onDone(true);
          }
        }}
        onBlur={() => void save(true)}
        className="-my-px h-6 min-w-0 rounded-mark border border-line-strong bg-control px-1 text-ui font-medium text-primary outline-none"
      />
      <p
        id={failureId}
        role="alert"
        className="text-small text-error [overflow-wrap:anywhere] empty:hidden"
      >
        {failure}
      </p>
    </div>
  );
}
