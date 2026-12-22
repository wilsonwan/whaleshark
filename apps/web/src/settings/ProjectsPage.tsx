import { useRepository } from "../mcp/Repository";
import { directorySummary, machinePlace } from "../connection/status";
import { useSeveralMachines } from "../machines/several";
import { ProjectIcon } from "../projects/ProjectIcon";
import { RemoveProjectDialog } from "../projects/RemoveProjectDialog";
import { Clones } from "../projects/Clones";
import { ProjectVariables } from "./ProjectVariables";
import { ProjectWorktrees } from "./ProjectWorktrees";
import { Ellipsis, FolderPlus } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { projectTrusts, trustNames, type ProjectTrust } from "../permissions/modes";
import { SourceProvider, useSource, useSourceState } from "../sessions/data";
import type { Project } from "../sessions/model";
import { openAddProject, openWordList, revealed, useOverlays } from "../shell/overlays";
import { Button } from "../ui/Button";
import { Menu, MenuCheckboxItem, MenuItem, MenuSeparator } from "../ui/Menu";
import { Select } from "../ui/SearchSelect";
import { useSelectAction } from "../ui/useSelectAction";
import { MachineCaption } from "./MachineCaption";
import { DefaultProjectTrust } from "./MachineSetting";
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
    const row = [...rows].find((candidate) => candidate.dataset.projectId === reveal);
    row?.scrollIntoView?.({ block: "nearest" });
    revealed();
  }, [shown, hidden, reveal, obsolete]);

  const counts = new Map<string, number>();
  for (const row of state?.sessions ?? [])
    if (row.archivedAt === null) counts.set(row.project, (counts.get(row.project) ?? 0) + 1);
  return (
    <SettingsPageBody>
      <MachineCaption />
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
        <DefaultProjectTrust />
      </SettingsGroup>
      <div ref={group}>
        <SettingsGroup title="Projects" actions={<AddProjectButton />}>
          {projects.length === 0 && (
            <p className="px-3.5 py-1.5 text-small text-muted">No projects</p>
          )}
          {projects.map((project) => (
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
              A trusted project's own agent settings, hooks and MCP servers run when an agent starts
              there.
            </p>
          )}
        </SettingsGroup>
      </div>
    </SettingsPageBody>
  );
}

const trustItems = projectTrusts.map((trust) => ({ value: trust, label: trustNames[trust] }));

function ProjectRow({
  project,
  sessions,
  several,
}: {
  project: Project;
  sessions: number;
  several: boolean;
}) {
  const source = useSource();
  const machine = useSourceState()?.machines.find((row) => row.id === project.machine);
  const repository = useRepository(project, machine?.name ?? project.machine);
  const offline = !!machine && directorySummary(machine).tone !== "connected";
  const [worktrees, showWorktrees] = useState(false);
  const [variables, showVariables] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const renameChosen = useRef(false);
  const [trustFailure, setTrustFailure] = useState<string | null>(null);
  const nameId = useId();
  const actions = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useLayoutEffect(() => {
    if (renaming || !refocus.current) return;
    refocus.current = false;
    actions.current?.focus();
  }, [renaming]);
  return (
    <div data-project-id={project.id} className="flex flex-col">
      <div className="flex items-center gap-4 px-3.5 py-1.5">
        <ProjectIcon project={project.id} name={project.name} size="-mr-1 size-6" />
        <div className="flex min-w-0 flex-1 flex-col">
          {renaming ? (
            <NameField
              project={project}
              onDone={(focusBack) => {
                refocus.current = focusBack;
                setRenaming(false);
              }}
            />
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
          onOpenChange={(open) => {
            if (open) renameChosen.current = false;
          }}
          finalFocus={() => !renameChosen.current}
          trigger={
            <Button ref={actions} className="shrink-0" aria-label={`Actions for ${project.name}`}>
              <Ellipsis className="size-4" />
            </Button>
          }
        >
          <MenuItem
            disabled={renaming}
            onClick={() => {
              renameChosen.current = true;
              setRenaming(true);
            }}
          >
            Rename
          </MenuItem>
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
          <MenuItem onClick={() => setRemoving(true)}>Remove project…</MenuItem>
        </Menu>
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
  project,
  onDone,
}: {
  project: Project;
  onDone: (focusBack: boolean) => void;
}) {
  const source = useSource();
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
    if (text === "" || text === project.name) {
      busy.current = true;
      onDone(!leaving);
      return;
    }
    busy.current = true;
    const outcome = await source.renameProject(project.id, text);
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
        defaultValue={project.name}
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
