import { FolderPlus } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useSource, useSourceState } from "../sessions/data";
import type { Project } from "../sessions/model";
import { openAddProject, revealed, useOverlays } from "../shell/overlays";
import { Button } from "../ui/Button";
import { SettingsGroup, SettingsPageBody } from "./SettingsGroup";

function sessionCount(count: number) {
  if (count === 0) return "No sessions";
  return count === 1 ? "1 session" : `${count} sessions`;
}

function AddProjectButton() {
  return (
    <div>
      <Button icon={<FolderPlus />} onClick={() => openAddProject("projects")}>
        Add project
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
  const { reveal } = useOverlays();
  const projects = [...(state?.projects ?? [])].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
  const group = useRef<HTMLDivElement>(null);
  const shown = reveal !== null && projects.some((project) => project.id === reveal);

  // The project the Add project dialog just added comes into view once the source reports it.
  useEffect(() => {
    if (!shown) return;
    const rows = group.current?.querySelectorAll<HTMLElement>("[data-project-id]") ?? [];
    const row = [...rows].find((candidate) => candidate.dataset.projectId === reveal);
    row?.scrollIntoView?.({ block: "nearest" });
    revealed();
  }, [shown, reveal]);

  if (projects.length === 0) {
    return (
      <SettingsPageBody>
        <p className="text-muted">No projects</p>
        <AddProjectButton />
      </SettingsPageBody>
    );
  }
  const sessions = state?.sessions ?? [];
  return (
    <SettingsPageBody>
      <AddProjectButton />
      <div ref={group}>
        <SettingsGroup title="Projects">
          {projects.map((project) => (
            <ProjectRow
              key={project.id}
              project={project}
              sessions={
                sessions.filter(
                  (session) => session.project === project.id && session.archivedAt === null,
                ).length
              }
            />
          ))}
        </SettingsGroup>
      </div>
    </SettingsPageBody>
  );
}

/** One project: its name, which the Rename button turns into a field, its folder and sessions. */
function ProjectRow({ project, sessions }: { project: Project; sessions: number }) {
  const [renaming, setRenaming] = useState(false);
  const nameId = useId();
  return (
    <div data-project-id={project.id} className="flex items-center gap-4 px-3.5 py-2.5">
      <div className="flex min-w-0 flex-1 flex-col">
        {renaming ? (
          <NameField project={project} onDone={() => setRenaming(false)} />
        ) : (
          <span id={nameId} className="min-w-0 truncate text-ui font-medium" title={project.name}>
            {project.name}
          </span>
        )}
        <span className="min-w-0 truncate text-small text-muted">
          <span className="font-code text-code">{project.path}</span>
        </span>
      </div>
      <span className="shrink-0 text-small text-muted">{sessionCount(sessions)}</span>
      {renaming ? null : (
        <Button aria-describedby={nameId} onClick={() => setRenaming(true)} className="shrink-0">
          Rename
        </Button>
      )}
    </div>
  );
}

/**
  The field that renames a project. Enter or leaving it saves, and Escape cancels. Text that is
  empty, or the same as before once trimmed, changes nothing. A failure keeps the field open.
*/
function NameField({ project, onDone }: { project: Project; onDone: () => void }) {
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

  async function save() {
    if (busy.current) return;
    const text = (field.current?.value ?? "").trim();
    if (text === "" || text === project.name) {
      busy.current = true;
      onDone();
      return;
    }
    busy.current = true;
    const outcome = await source.renameProject(project.id, text);
    if (outcome.ok) {
      onDone();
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
            void save();
          } else if (event.key === "Escape") {
            // Escape leaves the field, not the settings window.
            event.preventDefault();
            event.stopPropagation();
            busy.current = true;
            onDone();
          }
        }}
        onBlur={() => void save()}
        className="-my-px h-6 min-w-0 rounded-sm border border-line-strong bg-elevated px-1 text-ui font-medium text-primary outline-none"
      />
      <p id={failureId} role="alert" className="text-small text-error empty:hidden">
        {failure}
      </p>
    </div>
  );
}
