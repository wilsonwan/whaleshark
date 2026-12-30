import { FolderPin, useFolderOrder } from "../folder-pins";
import { Ellipsis, PencilLine } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { ProjectView } from "../history";
import {
  changeable,
  NameField,
  newHereMark,
  openSession,
  ProjectComputers,
  ProjectIcon,
  useChangeAll,
  useFolderArchive,
  useRenaming,
} from "../projects";
import {
  entryNamed,
  type JoinedProject,
  SourceProvider,
  useSource,
  useSourceState,
} from "../sessions";
import { SettingsGroup, SettingsRow, TitleInstructionsRow } from "../settings";
import { openProjectSettings, PageHeader } from "../shell";
import { Badge } from "../ui/Badge";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem } from "../ui/Menu";
import { GitTextRows } from "./GitTextRows";
import { IconDialog } from "./IconDialog";
import { OnComputer, StartRows, useStartTargets } from "./StartRows";

interface ProjectPageProps {
  view: ProjectView;
  sessions: (entry: JoinedProject) => ReactNode;
}

export function ProjectPage({ view, sessions }: ProjectPageProps) {
  const entry = entryNamed(useSourceState()?.projects ?? [], view.id);
  return entry ? <Page key={entry.id} entry={entry} sessions={sessions} /> : null;
}

function Page({ entry, sessions }: { entry: JoinedProject } & Pick<ProjectPageProps, "sessions">) {
  const root = useSource();
  const state = useSourceState();
  const targets = changeable(root, state?.machines, entry);
  const isAlone = (state?.machines.length ?? 0) < 2;
  const first = targets.find(({ project }) => !project.archived);
  const archive = useFolderArchive(entry);
  return (
    <div data-view="project" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <Header entry={entry} />
      <div
        data-column
        className="mx-auto flex w-full max-w-[712px] flex-col gap-5 px-7.5 pt-3 pb-12"
      >
        {first && (
          <button
            type="button"
            {...{ [newHereMark]: "" }}
            className="-mx-3.5 flex min-h-11 items-center gap-3 rounded-row px-3.5 text-start text-ui font-medium text-accent hover:bg-hover"
            onClick={() => openSession(first.project.id, first.project.machine)}
          >
            <PencilLine aria-hidden className="size-4 shrink-0" />
            New session here
          </button>
        )}
        {sessions(entry)}
        <StartRows entry={entry} isAlone={isAlone} />
        <TitleInstructionsRow targets={targets} />
        <GitTextRows entry={entry} />
        {archive.visible && (
          <SettingsGroup label="Folder archive">
            <SettingsRow
              name={archive.restore ? "New session choices" : "Archive folder"}
              description={
                archive.restore
                  ? "Bring this folder back to the choices for new sessions."
                  : "Hide this folder from new session choices. Its sessions and files will stay."
              }
              control={() => archive.button}
              failure={archive.problem}
            />
          </SettingsGroup>
        )}
        {!isAlone && (
          <SettingsGroup title="Computers">
            <ProjectComputers
              entry={entry}
              row={(project, computer) => <OnComputer project={project} computer={computer} />}
            />
          </SettingsGroup>
        )}
      </div>
    </div>
  );
}

function Header({ entry }: { entry: JoinedProject }) {
  const root = useSource();
  const machines = useSourceState()?.machines;
  const pinKeys = useFolderOrder().keys.get(entry.id);
  const changeAll = useChangeAll(entry);
  const { renaming, setRenaming, startRename, actions, menuFocus } = useRenaming();
  const [open, setOpen] = useState(false);
  const [chooser] = useStartTargets(entry);
  const first = entry.projects[0]!;
  const place =
    entry.projects.length > 1
      ? entry.projects
          .map(({ machine }) => machines?.find(({ id }) => id === machine)?.name ?? machine)
          .join(", ")
      : first.path;
  return (
    <>
      <PageHeader
        belongsTo={
          <div className="flex min-w-0 items-center gap-2.5 px-1.5">
            <ProjectIcon project={first.id} name={entry.name} size="size-5" />
            {renaming ? (
              <NameField
                name={entry.name}
                rename={(name) =>
                  changeAll(({ project, source }) => source.renameProject(project.id, name))
                }
                onDone={setRenaming}
              />
            ) : (
              <h1 data-page-title="" className="min-w-0 truncate text-title">
                <bdi>{entry.name}</bdi>
              </h1>
            )}
            {entry.archived && <Badge className="shrink-0">Archived</Badge>}
            <span className="min-w-12 shrink-4 truncate text-muted @max-md:hidden">{place}</span>
          </div>
        }
      >
        <Menu
          align="end"
          {...menuFocus}
          trigger={
            <IconButton
              ref={actions}
              data-folder-actions=""
              label={`Actions for ${entry.name}`}
              icon={<Ellipsis />}
            />
          }
        >
          <FolderPin pinKeys={pinKeys} />
          <MenuItem disabled={renaming} onClick={startRename}>
            Rename
          </MenuItem>
          {chooser && <MenuItem onClick={() => setOpen(true)}>Change icon…</MenuItem>}
          <MenuItem
            onClick={() => openProjectSettings(first.id, root.forMachine?.(first.machine) ?? root)}
          >
            Folder settings
          </MenuItem>
        </Menu>
      </PageHeader>
      {open && chooser && (
        <SourceProvider source={chooser.source}>
          <IconDialog entry={entry} project={chooser.project} onClose={() => setOpen(false)} />
        </SourceProvider>
      )}
    </>
  );
}
