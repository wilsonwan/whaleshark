import { Repository } from "../mcp/Repository";
import { machineDescription } from "../connection/status";
import { useMachinesStore } from "../machines/context";
import { Clones } from "../projects/Clones";
import { ProjectWorktrees } from "./ProjectWorktrees";
import { FolderPlus } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { projectTrusts, trustNames, type ProjectTrust } from "../permissions/modes";
import { SourceProvider, useSource, useSourceState } from "../sessions/data";
import type { Project } from "../sessions/model";
import { openAddProject, openWordList, revealed, useOverlays } from "../shell/overlays";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";
import { useSelectAction } from "../ui/useSelectAction";
import { SettingsGroup, SettingsPageBody } from "./SettingsGroup";

function sessionCount(count: number) {
  if (count === 0) return "No sessions";
  return count === 1 ? "1 session" : `${count} sessions`;
}

/** Marks the Add project button, which takes focus when the dialog it opened closes. */
export const addProjectButtonMark = "data-add-project";

function AddProjectButton({ machine }: { machine?: { id: string; name: string } }) {
  return (
    <div>
      <Button
        {...{ [addProjectButtonMark]: machine?.id ?? "" }}
        icon={<FolderPlus />}
        onClick={() => openAddProject("projects", machine?.id)}
      >
        {machine ? "Add project on " + machine.name : "Add project"}
      </Button>
    </div>
  );
}

/**
  The projects, by name, with their folders and how many sessions are not archived. A project
  can be renamed here, and a folder added.
*/
export function ProjectsPage() {
  const state = useSourceState();
  const source = useSource();
  const { reveal, revealSource } = useOverlays();
  const store = useMachinesStore();
  const added = state?.machines.find((row) => row.id === revealSource?.machineId);
  const obsolete =
    !!revealSource?.machineId && (!added || source.forMachine?.(added.id) !== revealSource);
  const hidden = !obsolete && added && state?.filter && state.filter !== added.id;
  const machines = state?.machines.filter((row) => !state.filter || state.filter === row.id);
  const projects = [
    ...(state?.projects.filter((p) => !state.filter || p.machine === state.filter) ?? []),
  ].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const group = useRef<HTMLDivElement>(null);
  const shown = reveal !== null && projects.some((project) => project.id === reveal);

  // The project the Add project dialog just added comes into view once the source reports it.
  useEffect(() => {
    if (obsolete) return revealed();
    if (!shown) return;
    const rows = group.current?.querySelectorAll<HTMLElement>("[data-project-id]") ?? [];
    const row = [...rows].find((candidate) => candidate.dataset.projectId === reveal);
    row?.scrollIntoView?.({ block: "nearest" });
    revealed();
  }, [shown, reveal, obsolete]);

  const counts = new Map<string, number>();
  for (const row of state?.sessions ?? [])
    if (row.archivedAt === null) counts.set(row.project, (counts.get(row.project) ?? 0) + 1);
  return (
    <SettingsPageBody>
      {projects.length === 0 && <p className="text-muted">No projects</p>}
      {hidden && added && (
        <div role="status">
          Project added on {added.name}.{" "}
          <Button onClick={() => store?.desktop.choose(added.id)}>
            Show projects on {added.name}
          </Button>
        </div>
      )}
      {source.forMachine ? (
        machines?.map((machine) => {
          const target = source.forMachine!(machine.id);
          return (
            <SourceProvider key={target.routeKey} source={target}>
              <AddProjectButton machine={machine} />
              {machine.active && <Clones />}
            </SourceProvider>
          );
        })
      ) : (
        <>
          <AddProjectButton />
          <Clones />
        </>
      )}
      {projects.length > 0 && (
        <>
          <div ref={group}>
            <SettingsGroup title="Projects">
              {projects.map((project) => (
                <SourceProvider
                  key={project.id}
                  source={source.forMachine?.(project.machine) ?? source}
                >
                  <ProjectRow project={project} sessions={counts.get(project.id) ?? 0} />
                </SourceProvider>
              ))}
            </SettingsGroup>
          </div>
          <p className="text-small text-muted">
            A trusted project's own agent settings, hooks and MCP servers run when an agent starts
            there.
          </p>
        </>
      )}
    </SettingsPageBody>
  );
}

/** One project: its name, which the Rename button turns into a field, its folder and sessions. */
const trustItems = projectTrusts.map((trust) => ({ value: trust, label: trustNames[trust] }));

function ProjectRow({ project, sessions }: { project: Project; sessions: number }) {
  const source = useSource();
  const machine = useSourceState()?.machines.find((row) => row.id === project.machine);
  const [renaming, setRenaming] = useState(false);
  const [trustFailure, setTrustFailure] = useState<string | null>(null);
  const nameId = useId();
  const rename = useRef<HTMLButtonElement>(null);
  /** Whether the Rename button takes focus back once the field is gone. */
  const refocus = useRef(false);
  useLayoutEffect(() => {
    if (renaming || !refocus.current) return;
    refocus.current = false;
    rename.current?.focus();
  }, [renaming]);
  return (
    <div data-project-id={project.id} className="flex flex-col">
      <div className="flex items-center gap-4 px-3.5 py-2.5">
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
              {machine && <span className="text-muted"> · {machineDescription(machine)}</span>}
            </span>
          )}
          <span className="min-w-0 truncate text-small text-muted">
            <span className="font-code text-code">{project.path}</span>
          </span>
        </div>
        <span className="shrink-0 text-small text-muted">{sessionCount(sessions)}</span>
        {project.trust === null ? null : (
          <TrustSelect
            project={project.id}
            trust={project.trust}
            nameId={renaming ? undefined : nameId}
            onFailure={setTrustFailure}
          />
        )}
        <Button
          aria-describedby={renaming ? undefined : nameId}
          onClick={() => openWordList(project.machine, project.id, source.routeKey)}
        >
          Word list
        </Button>
        {renaming ? null : (
          <Button
            ref={rename}
            aria-describedby={nameId}
            onClick={() => setRenaming(true)}
            className="shrink-0"
          >
            Rename
          </Button>
        )}
      </div>
      <ProjectWorktrees project={project.id} nameId={nameId} />
      <Repository project={project} machine={machine?.name ?? project.machine} />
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

/**
  The field that renames a project. Enter or leaving it saves, and Escape cancels. Text that is
  empty, or the same as before once trimmed, changes nothing. A failure keeps the field open.
  When the field is done, focus goes back to the Rename button, unless the user moved it away.
*/
function NameField({
  project,
  onDone,
}: {
  project: Project;
  /** Called once the field is done. `focusBack` is false when the user moved focus away. */
  onDone: (focusBack: boolean) => void;
}) {
  const source = useSource();
  const field = useRef<HTMLInputElement>(null);
  const failureId = useId();
  const [failure, setFailure] = useState<string | null>(null);
  /** True while a rename is on its way, or once the field is done. */
  const busy = useRef(false);
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);

  /** Whether focus is still in the field, or nowhere, so that it can go back to the button. */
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
            // Escape leaves the field, not the settings window.
            event.preventDefault();
            event.stopPropagation();
            busy.current = true;
            onDone(true);
          }
        }}
        onBlur={() => void save(true)}
        className="-my-px h-6 min-w-0 rounded-sm border border-line-strong bg-elevated px-1 text-ui font-medium text-primary outline-none"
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
