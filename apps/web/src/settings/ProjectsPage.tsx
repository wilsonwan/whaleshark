import { FolderPin, useFolderArrangement } from "../folder-pins";
import { useRepository } from "../mcp/Repository";
import { directorySummary, machinePlace } from "../connection";
import { ConnectionIcon } from "../machines";
import { useSeveralMachines } from "../machines/several";
import { JoinedProjectIcon, ProjectIcon } from "../projects/ProjectIcon";
import {
  BringingState,
  bringTo,
  changeable,
  NameField,
  ProjectComputers,
  showProject,
  TrustSelect,
  useBringing,
  useChangeAll,
  useComputers,
  useFolderArchive,
  useRenaming,
  wayToBring,
  RelocateFolder,
} from "../projects";
import { Clones } from "../projects/Clones";
import { FolderBrowserAccess } from "./FolderBrowserAccess";
import {
  agentBrowserAccessFeature,
  folderCommandsFeature,
  sessionTitleInstructionsFeature,
} from "@whaleshark/protocol";
import { DefaultSource, RepositoryError } from "./RepositoryDefaults";
import { ProjectCommands } from "./ProjectCommands";
import { FolderApprovals, supportsApprovals } from "./FolderApprovals";
import { ProjectVariables } from "./ProjectVariables";
import { ProjectWorktrees } from "./ProjectWorktrees";
import { Ellipsis, FolderPlus } from "lucide-react";
import {
  Activity,
  type ReactElement,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  hasFeature,
  joinProjects,
  type JoinedProject,
  type Project,
  projectOn,
  SourceProvider,
  useConnection,
  useSource,
  useSourceState,
  ownSessions,
} from "../sessions";
import { openAddProject, openWordList, revealed, useOverlays } from "../shell/overlays";
import { Button } from "../ui/Button";
import { Menu, MenuCheckboxItem, MenuItem } from "../ui/Menu";
import { DefaultProjectTrust } from "./MachineSetting";
import { ProjectsFolder } from "./ProjectsFolder";
import { chooseScope, ownScope, useScope } from "./scope";
import { SegmentedControl } from "../ui/SegmentedControl";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";
import { TitleInstructionsRow, titleTargets } from "./TitleInstructionsRow";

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
      Add folder…
    </Button>
  );
}

interface FolderPlace {
  slot?: HTMLDivElement;
  focused?: HTMLElement;
}

function FolderRow({ row, place }: { row: ReactElement; place: FolderPlace }) {
  const [host] = useState(() => document.createElement("div"));
  const previous = useRef(place);
  useLayoutEffect(() => {
    const { focused } = previous.current;
    previous.current = place;
    if (!place.slot || host.parentNode === place.slot) return;
    place.slot.append(host);
    focused?.focus({ preventScroll: true });
  }, [host, place]);
  return createPortal(row, host);
}

function folderPlace(row: ReactElement) {
  const place: FolderPlace = {};
  const attach = (slot: HTMLDivElement | null) => {
    if (!slot) return;
    place.slot = slot;
    return () => {
      const focused = slot.ownerDocument.activeElement;
      if (focused instanceof HTMLElement && slot.contains(focused)) place.focused = focused;
    };
  };
  return {
    slot: <div key={row.key} ref={attach} />,
    content: <FolderRow key={row.key} row={row} place={place} />,
  };
}

export function ProjectsPage() {
  const state = useSourceState();
  const source = useSource();
  const { reveal: requested, revealSource } = useOverlays();
  const several = useSeveralMachines();
  const added = state?.machines.find((row) => row.id === revealSource?.machineId);
  const obsolete =
    !!revealSource?.machineId && (!added || source.forMachine?.(added.id) !== revealSource);
  const { chosen } = useScope();
  const arrangement = useFolderArrangement();
  const {
    compare,
    pinned: { keys },
  } = arrangement;
  const projects = (state?.projects ?? [])
    .filter((project) => !project.withoutFolder && (chosen === null || project.machine === chosen))
    .sort(
      (a, b) => compare(a, b) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    );
  const all = joinProjects(state?.projects ?? []).toSorted(compare);
  const sortedFolders = () =>
    all.toSorted(
      (a, b) => compare(a, b) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    );
  const entries = several && chosen === null ? sortedFolders() : null;
  const automatic = () =>
    (entries ?? sortedFolders())
      .toSorted((a, b) => Number(!!a.archived) - Number(!!b.archived))
      .map(({ id }) => id);
  const byProject = new Map(
    all.flatMap((entry) => entry.projects.map((row) => [row.id, entry] as const)),
  );
  const folder = requested && chosen ? byProject.get(requested) : undefined;
  const targets = folder ? titleTargets(changeable(source, state?.machines, folder)) : [];
  const reveal =
    (targets.find(({ project }) => project.machine === chosen) ?? targets[0])?.project.id ??
    requested;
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
  for (const row of ownSessions(state?.sessions))
    if (row.archivedAt === null) counts.set(row.project, (counts.get(row.project) ?? 0) + 1);
  const ids = (archived: boolean) =>
    (entries ?? projects)
      .filter((row) => !!(entries ? row.archived : byProject.get(row.id)?.archived) === archived)
      .map((row) => row.id);
  const shownFolders = ids(false);
  const archivedFolders = ids(true);
  const moves = (index: number, archived: boolean) => {
    if (!arrangement.order) return null;
    const visible = archived ? archivedFolders : shownFolders;
    return (
      <>
        <MenuItem
          disabled={index <= 0}
          onClick={() => {
            arrangement.move(visible, index, index - 1, automatic);
          }}
        >
          Move up
        </MenuItem>
        <MenuItem
          disabled={index >= visible.length - 1}
          onClick={() => {
            arrangement.move(visible, index, index + 1, automatic);
          }}
        >
          Move down
        </MenuItem>
      </>
    );
  };
  const rows = (archived: boolean) =>
    entries
      ? entries
          .filter((entry) => !!entry.archived === archived)
          .map((entry, index) => (
            <JoinedRow
              key={entry.id}
              entry={entry}
              pinKeys={keys.get(entry.id)}
              moves={moves(index, archived)}
              sessions={entry.projects.reduce((sum, { id }) => sum + (counts.get(id) ?? 0), 0)}
              isAlone={!all.some((other) => other !== entry && isOfOneName(entry, other))}
              isRevealed={entry.projects.some(({ id }) => id === reveal)}
            />
          ))
      : projects
          .filter((project) => !!byProject.get(project.id)?.archived === archived)
          .map((project, index) => (
            <SourceProvider
              key={project.id}
              source={source.forMachine?.(project.machine) ?? source}
            >
              <ProjectRow
                entry={byProject.get(project.id)!}
                project={project}
                pinKeys={keys.get(project.id)}
                moves={moves(index, archived)}
                sessions={counts.get(project.id) ?? 0}
                several={several}
                isRevealed={project.id === reveal}
              />
            </SourceProvider>
          ));
  const active = rows(false).map(folderPlace);
  const archived = rows(true).map(folderPlace);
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
      <SettingsGroup title="New folders">
        <ProjectsFolder />
        <DefaultProjectTrust />
      </SettingsGroup>
      <div ref={group} className="flex flex-col gap-5">
        <SettingsGroup title="Folders" actions={<AddProjectButton />}>
          {arrangement.order && (
            <SettingsRow
              name="Folder order"
              description="Automatic puts pinned folders first. Manual keeps folders where you put them."
              control={(id) => (
                <SegmentedControl
                  aria-labelledby={id}
                  options={[
                    { value: "automatic", label: "Automatic" },
                    { value: "manual", label: "Manual" },
                  ]}
                  value={arrangement.mode}
                  onValueChange={(mode) => arrangement.choose(mode, automatic)}
                />
              )}
              failure={arrangement.failure}
            />
          )}
          {projects.length === 0 && (
            <p className="px-3.5 py-1.5 text-small text-muted">No folders</p>
          )}
          {active.map(({ slot }) => slot)}
          {projects.length > 0 && (
            <p className="px-3.5 py-1.5 text-small text-muted">
              Agents run what a trusted folder brings along: its own settings, hooks and MCP
              servers.
            </p>
          )}
        </SettingsGroup>
        {archived.length > 0 && (
          <SettingsGroup title="Archived">{archived.map(({ slot }) => slot)}</SettingsGroup>
        )}
        {[...active, ...archived].map(({ content }) => content)}
      </div>
      {chosen !== null && <FromOtherComputers machine={chosen} entries={all} />}
    </SettingsPageBody>
  );
}

/** Whether two entries are kept apart only because the person said so. */
const isOfOneName = (a: JoinedProject, b: JoinedProject) =>
  a.sharedKey !== undefined && a.sharedKey === b.sharedKey;

function useFolderDetails(reveal: boolean) {
  const [open, setOpen] = useState<boolean>();
  if (reveal && !open) setOpen(true);
  return { open: open ?? false, hasOpened: open !== undefined, toggle: () => setOpen(!open) };
}

/** A project with the computers it is on. What belongs to one computer opens below. */
function JoinedRow({
  pinKeys,
  moves,
  entry,
  sessions,
  isAlone,
  isRevealed,
}: {
  entry: JoinedProject;
  pinKeys: string[] | undefined;
  moves: ReactNode;
  sessions: number;
  isAlone: boolean;
  isRevealed: boolean;
}) {
  const root = useSource();
  const machines = useSourceState()?.machines;
  const computers = useComputers();
  const bringing = useBringing();
  const details = useFolderDetails(isRevealed);
  const archive = useFolderArchive(entry);
  const [failure, setFailure] = useState<string | null>(null);
  const { renaming, setRenaming, startRename, actions, menuFocus } = useRenaming();
  const id = useId();
  const on = computers.filter((computer) => projectOn(entry, computer.id));
  const key = wayToBring(entry)?.key;
  const coming = bringing.filter((one) => one.key === key);
  const stopped = coming.filter((one) => one.failure);
  const nameOf = (machine: string) => computers.find((one) => one.id === machine)?.name ?? machine;
  const onAll = useChangeAll(entry);
  const setApart = async (apart: boolean) => {
    const outcome = await onAll(({ project, source }) => source.setProjectApart(project.id, apart));
    setFailure(outcome.ok ? null : outcome.failure.message);
  };
  const isJoinedByName = entry.address === undefined && entry.projects.length > 1;
  return (
    <div data-project-id={entry.projects.map((project) => project.id).join(" ")}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-3.5 py-1.5">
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
            aria-expanded={details.open}
            aria-controls={id}
            className="flex min-w-0 flex-1 flex-col rounded-row text-start"
            onClick={details.toggle}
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
        {archive.restore && archive.button}
        <Menu
          align="end"
          {...menuFocus}
          trigger={
            <Button ref={actions} className="shrink-0" aria-label={`Actions for ${entry.name}`}>
              <Ellipsis className="size-4" />
            </Button>
          }
        >
          <MenuItem onClick={() => showProject(entry.id)}>Open folder</MenuItem>
          <FolderPin pinKeys={pinKeys} />
          {moves}
          <MenuItem disabled={renaming} onClick={startRename}>
            Rename
          </MenuItem>
          {isJoinedByName && (
            <MenuItem onClick={() => void setApart(true)}>These are different folders</MenuItem>
          )}
          {entry.apart && !isAlone && (
            <MenuItem onClick={() => void setApart(false)}>These are the same folder</MenuItem>
          )}
          {!archive.restore && archive.menu}
        </Menu>
      </div>
      {failure !== null && (
        <p role="alert" className="px-3.5 pb-2.5 text-small text-error wrap-anywhere">
          {failure}
        </p>
      )}
      <div id={id} hidden={!details.open} className="ps-8.5 pb-1.5">
        {details.hasOpened && <TitleInstructionsRow targets={changeable(root, machines, entry)} />}
        {details.hasOpened && <FolderBrowserAccess targets={changeable(root, machines, entry)} />}
        {details.open && (
          <ProjectComputers
            entry={entry}
            row={(project) => (
              <ProjectRow key={project.id} entry={entry} project={project} ofEntry />
            )}
          />
        )}
      </div>
      {archive.notice}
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
            <JoinedProjectIcon entry={entry} size="-mr-1 size-6" />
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

function ProjectRow({
  entry,
  project,
  pinKeys,
  moves,
  sessions = 0,
  several = false,
  ofEntry = false,
  isRevealed = false,
}: {
  entry: JoinedProject;
  project: Project;
  pinKeys?: string[] | undefined;
  moves?: ReactNode;
  sessions?: number;
  several?: boolean;
  isRevealed?: boolean;
  /** Whether it stands below its project, for one computer. */
  ofEntry?: boolean;
}) {
  const source = useSource();
  const machine = useSourceState()?.machines.find((row) => row.id === project.machine);
  const repository = useRepository(project, machine?.name ?? project.machine);
  const offline = !!machine && directorySummary(machine).tone !== "connected";
  const supportsDetails =
    !offline &&
    (hasFeature(source.getConnection(), sessionTitleInstructionsFeature) ||
      hasFeature(source.getConnection(), agentBrowserAccessFeature));
  const titles = useFolderDetails(isRevealed);
  const [worktrees, showWorktrees] = useState(false);
  const [commands, showCommands] = useState(false);
  const supportsCommands = hasFeature(source.getConnection(), folderCommandsFeature);
  const [approvals, showApprovals] = useState(false);
  const offersApprovals = supportsApprovals(useConnection());
  const [variables, showVariables] = useState(false);
  const archive = useFolderArchive(entry);
  const { renaming, setRenaming, startRename, actions, menuFocus } = useRenaming();
  const [trustFailure, setTrustFailure] = useState<string | null>(null);
  const nameId = useId();
  return (
    <div data-project-id={ofEntry ? undefined : project.id} className="flex flex-col">
      <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1.5 px-3.5 py-1.5">
        {ofEntry ? (
          <ConnectionIcon machine={project.machine} className="size-4 text-muted" />
        ) : (
          <ProjectIcon own project={project.id} name={project.name} size="-mr-1 size-6" />
        )}
        <DefaultSource project={project} />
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
              {supportsDetails ? (
                <button
                  type="button"
                  className="max-w-full truncate rounded-row text-start hover:underline"
                  aria-expanded={titles.open}
                  onClick={titles.toggle}
                >
                  {project.name}
                </button>
              ) : (
                <span className="truncate">{project.name}</span>
              )}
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
          <RelocateFolder project={project.id} />
        </div>
        <div className="flex flex-wrap items-center justify-end gap-4 max-[30rem]:gap-2">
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
          {!ofEntry && archive.restore && archive.button}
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
              <>
                <MenuItem onClick={() => showProject(project.id)}>Open folder</MenuItem>
                <FolderPin pinKeys={pinKeys} />
                {moves}
                <MenuItem disabled={renaming} onClick={startRename}>
                  Rename
                </MenuItem>
              </>
            )}
            <MenuItem onClick={() => openWordList(project.machine, project.id, source.routeKey)}>
              Word list
            </MenuItem>
            {offersApprovals && (
              <MenuCheckboxItem closeOnClick checked={approvals} onCheckedChange={showApprovals}>
                Folder approvals
              </MenuCheckboxItem>
            )}
            <MenuCheckboxItem closeOnClick checked={worktrees} onCheckedChange={showWorktrees}>
              Worktrees
            </MenuCheckboxItem>
            {supportsCommands && (
              <MenuCheckboxItem closeOnClick checked={commands} onCheckedChange={showCommands}>
                Commands
              </MenuCheckboxItem>
            )}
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
            {!ofEntry && !archive.restore && archive.menu}
          </Menu>
        </div>
      </div>
      {!ofEntry && archive.notice}
      {titles.hasOpened && supportsDetails && (
        <div hidden={!titles.open} className="mx-3.5">
          <TitleInstructionsRow targets={[{ source, project }]} />
          <FolderBrowserAccess targets={[{ source, project }]} />
        </div>
      )}
      <RepositoryError project={project} />
      {offersApprovals && approvals && <FolderApprovals project={project.id} />}
      {worktrees && <ProjectWorktrees project={project.id} />}
      {commands && (
        <Activity mode={supportsCommands ? "visible" : "hidden"}>
          <ProjectCommands project={project} offline={offline} />
        </Activity>
      )}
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
