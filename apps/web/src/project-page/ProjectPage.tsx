import { folderCommandsFeature, repositoryDefaultsFeature } from "@whaleshark/protocol";
import { FolderPin, useFolderOrder } from "../folder-pins";
import { Ellipsis, PencilLine } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { ProjectView } from "../history";
import { Button } from "../ui/Button";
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
  hasFeature,
  type JoinedProject,
  SourceProvider,
  useSource,
  useSourceState,
} from "../sessions";
import {
  FolderBrowserAccess,
  ProjectCommands,
  RepositoryError,
  SettingsGroup,
  SettingsRow,
  TitleInstructionsRow,
} from "../settings";
import { openProjectSettings, PageHeader } from "../shell";
import { Badge } from "../ui/Badge";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem } from "../ui/Menu";
import { AutoPullRows } from "./AutoPullRows";
import { FolderAgents } from "./FolderAgents";
import { GitTextRows } from "./GitTextRows";
import { IconDialog } from "./IconDialog";
import { OnComputer, StartRows, useChooseAll, useStartTargets } from "./StartRows";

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
  const [local] = targets;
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
        {targets.map(
          ({ project, source }) =>
            project.repositoryDefaults &&
            hasFeature(source.getConnection(), repositoryDefaultsFeature) && (
              <SourceProvider key={project.machine} source={source}>
                <RepositoryError project={project} />
                {!!project.repositoryDefaults.commands.length &&
                  hasFeature(source.getConnection(), folderCommandsFeature) && (
                    <ProjectCommands project={project} offline={false} />
                  )}
              </SourceProvider>
            ),
        )}
        {sessions(entry)}
        <StartRows entry={entry} isAlone={isAlone} />
        {isAlone && local && (
          <SourceProvider source={local.source}>
            <FolderAgents project={local.project} />
          </SourceProvider>
        )}
        <TitleInstructionsRow targets={targets} />
        <FolderBrowserAccess targets={targets} />
        <GitTextRows entry={entry} />
        <AutoPullRows entry={entry} />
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

function useFolderMenu(entry: JoinedProject) {
  const { renaming, setRenaming, startRename, actions, menuFocus } = useRenaming();
  const [open, setOpen] = useState(false);
  const [chooser] = useStartTargets(entry);
  const [openingTarget, setOpeningTarget] = useState<typeof chooser>();
  const show = (next: typeof open) => {
    setOpeningTarget(next ? chooser : undefined);
    setOpen(next);
  };
  return {
    renaming,
    setRenaming,
    startRename,
    actions,
    menuFocus,
    open,
    setOpen: show,
    chooser: chooser ?? openingTarget,
  };
}

function Header({ entry }: { entry: JoinedProject }) {
  const { renaming, setRenaming, startRename, actions, menuFocus, open, setOpen, chooser } =
    useFolderMenu(entry);
  const pinKeys = useFolderOrder().keys.get(entry.id);
  const root = useSource();
  const changeAll = useChangeAll(entry);
  const machines = useSourceState()?.machines;
  const { targets, chooseAll } = useChooseAll(entry);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const reset = async () => {
    if (resetting) return;
    setResetting(true);
    setResetError(null);
    const outcome = await chooseAll({ icon: null, folderMark: null });
    setResetting(false);
    if (!outcome.ok) setResetError(outcome.failure.message);
  };
  const canReset = targets.some(({ project }) => project.icon !== undefined || project.folderMark);
  const first = entry.projects[0]!;
  const place =
    entry.projects.length > 1
      ? entry.projects
          .map(({ machine }) => machines?.find(({ id }) => id === machine)?.name ?? machine)
          .join(", ")
      : first.path;
  return (
    <>
      {resetError && (
        <div className="mx-auto flex w-full max-w-[712px] items-center gap-3 px-7.5 py-2">
          <p
            role="alert"
            className="min-w-0 flex-1 text-small whitespace-pre-line text-error wrap-anywhere"
          >
            {resetError}
          </p>
          <Button size="small" onClick={() => void reset()}>
            Try again
          </Button>
        </div>
      )}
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
          disabled={resetting}
          finalFocus={menuFocus.finalFocus}
          onOpenChange={(show) => {
            menuFocus.onOpenChange(show);
            if (show) setResetError(null);
          }}
          trigger={
            <IconButton
              ref={actions}
              focusableWhenDisabled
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
            hidden={!canReset}
            disabled={!canReset || resetting}
            onClick={() => void reset()}
          >
            Use automatic icon
          </MenuItem>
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
