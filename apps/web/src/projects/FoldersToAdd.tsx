import { repositoryAddress } from "@whaleshark/protocol";
import { Folder } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  dayText,
  joinProjects,
  type JoinedProject,
  type Project,
  projectOn,
  ready,
  useConnection,
  useSource,
  useSourceState,
} from "../sessions";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { type Bringing, bringTo, useBringing, wayToBring } from "./bringing";
import { BringingState } from "./BringingState";
import type { FoundFolder } from "./git-folder-search";
import { ProjectIcon } from "./ProjectIcon";
import { useProjectPlaces } from "./project-places";

const shownAtFirst = 5;
const none: readonly Project[] = [];

/** The entries with those that were among them before, so that a row stays after its Add. */
function useKept<T>(entries: readonly T[], idOf: (entry: T) => string): readonly T[] {
  const [kept, setKept] = useState<ReadonlyMap<string, T>>(new Map());
  const added = entries.filter((entry) => !kept.has(idOf(entry)));
  if (!added.length) return [...kept.values()];
  const next = new Map([...kept, ...added.map((entry) => [idOf(entry), entry] as const)]);
  setKept(next);
  return [...next.values()];
}

/** The name of the folder that a project of another computer is looked for in first. */
function folderOf(what: Bringing["what"]) {
  if (what.folder !== undefined) return what.folder;
  const address = repositoryAddress(what.address ?? "");
  return address && "folder" in address ? address.folder : undefined;
}

/**
 * What can become a project on a computer that was just added: the projects of the person's other
 * computers and the folders where agents worked before.
 */
export function FoldersToAdd({ machine, labelledBy }: { machine: string; labelledBy: string }) {
  const live = ready(useConnection());
  const all = useSourceState()?.projects ?? none;
  const here = all.filter((project) => project.machine === machine);
  const places = useProjectPlaces(live, here);
  const bringing = useBringing();
  const [showsAll, setShowsAll] = useState(false);

  const offered = useKept(
    joinProjects(all).filter((entry) => !projectOn(entry, machine) && wayToBring(entry)),
    (entry) => wayToBring(entry)!.key,
  );
  const brought = new Set(offered.map((entry) => folderOf(wayToBring(entry)!.what)));
  const before = useKept(places.before, ({ path }) => path).filter(
    ({ name }) => !brought.has(name),
  );
  const has = (entry: JoinedProject) =>
    here.some((project) => wayToBring(project)?.key === wayToBring(entry)!.key);

  const rows = [
    ...offered.map((entry) => {
      const { key } = wayToBring(entry)!;
      return (
        <ProjectOfOthers
          key={key}
          entry={entry}
          isHere={has(entry)}
          coming={bringing.find((one) => one.machine === machine && one.key === key)}
          isReady={live}
          add={() => bringTo([machine], entry)}
        />
      );
    }),
    ...before.map((folder) => (
      <FolderBefore
        key={folder.path}
        folder={folder}
        isHere={here.some(({ path }) => path === folder.path)}
        disabled={!live}
      />
    )),
  ];
  if (!rows.length)
    return places.isLooking ? (
      <p role="status" className="py-2 text-muted">
        Looking for folders…
      </p>
    ) : null;
  return (
    <>
      <ul aria-labelledby={labelledBy} className="flex flex-col">
        {showsAll ? rows : rows.slice(0, shownAtFirst)}
      </ul>
      {!showsAll && rows.length > shownAtFirst && (
        <Button
          variant="quiet"
          size="small"
          className="-ml-3 self-start"
          onClick={() => setShowsAll(true)}
        >
          Show all {rows.length}
        </Button>
      )}
    </>
  );
}

function FolderToAdd({
  icon,
  name,
  detail,
  problem,
  children,
}: {
  icon: ReactNode;
  name: string;
  detail?: ReactNode;
  problem?: string | null;
  children: ReactNode;
}) {
  return (
    <li className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 py-1">
      <span className="flex size-6 shrink-0 items-center justify-center text-muted">{icon}</span>
      <div className="flex min-w-32 flex-1 flex-col">
        <span className="truncate text-ui">
          <Revealed text={name} />
        </span>
        {detail && <span className="truncate text-small text-muted">{detail}</span>}
      </div>
      {children}
      {problem && (
        <p role="alert" className="basis-full pl-9 text-small text-error wrap-anywhere">
          {problem}
        </p>
      )}
    </li>
  );
}

const Added = () => (
  <span role="status" className="text-small text-muted">
    Added
  </span>
);

function AddButton({
  name,
  disabled,
  onClick,
}: {
  name: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <Button size="small" aria-label={`Add ${name}`} disabled={disabled} onClick={onClick}>
      Add
    </Button>
  );
}

function ProjectOfOthers({
  entry,
  isHere,
  coming,
  isReady,
  add,
}: {
  entry: JoinedProject;
  isHere: boolean;
  coming: Bringing | undefined;
  isReady: boolean;
  add: () => void;
}) {
  const names = useSourceState()
    ?.machines.filter(({ id }) => projectOn(entry, id))
    .map(({ name }) => name);
  return (
    <FolderToAdd
      icon={<ProjectIcon project={entry.projects[0]!.id} name={entry.name} size="size-6" />}
      name={entry.name}
      detail={entry.address ?? names?.join(", ")}
    >
      {isHere ? (
        <Added />
      ) : coming ? (
        <BringingState entry={coming} isReady={isReady} />
      ) : (
        <AddButton name={entry.name} disabled={!isReady} onClick={add} />
      )}
    </FolderToAdd>
  );
}

function FolderBefore({
  folder,
  isHere,
  disabled,
}: {
  folder: FoundFolder;
  isHere: boolean;
  disabled: boolean;
}) {
  const source = useSource();
  const [isAdding, setAdding] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function add() {
    setAdding(true);
    setProblem(null);
    const outcome = await source.addProject(folder.path);
    setAdding(false);
    if (!outcome.ok) setProblem(outcome.failure.message);
  }
  return (
    <FolderToAdd
      icon={<Folder className="size-4.5 stroke-[1.75]" />}
      name={folder.name}
      detail={
        <>
          <Revealed text={folder.shown} />
          {folder.used !== null && ` · ${dayText(folder.used, Date.now())}`}
        </>
      }
      problem={problem}
    >
      {isHere ? (
        <Added />
      ) : (
        <AddButton name={folder.name} disabled={disabled || isAdding} onClick={() => void add()} />
      )}
    </FolderToAdd>
  );
}
