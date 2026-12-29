import { useFolderOrder } from "../folder-pins";
import {
  errorCode,
  repositoryAddress,
  withoutCloneCommand,
  type ListedRepository,
} from "@whaleshark/protocol";
import { Folder, FolderPlus, GitBranch, House } from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { PathText } from "../git";
import { GitHubStep, usePlaces } from "../github";
import { inSentence, useMachineName } from "../machines";
import {
  checkFolderName,
  dayText,
  entryPath,
  useClones,
  useSource,
  type Project,
} from "../sessions";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Revealed } from "../ui/Revealed";
import { Row, type RowProps } from "../ui/Row";
import { SectionHeading } from "../ui/SectionHeading";
import { AlsoOn } from "./AlsoOn";
import { CloneNotice } from "./Clones";
import type { FoundFolder } from "./git-folder-search";
import { GitHubMark } from "../ui/GitHubMark";
import { inWindowsNote, inWindowsTitle } from "./GitFolderRows";
import { useMakesFolder, type MakesFolder } from "./make-folder";
import { useOffersRepositories } from "./new-folder";
import { matchingByName, type useProjectPlaces } from "./project-places";
import { readingOf, repositoryLabel, useProjectOf, useRepositories } from "./repositories";
import { isMissing, useRepositoryLookup, type Lookup } from "./repository-lookup";
import { useTypedFolders } from "./typed-folder";

const shownAtFirst = 5;
const mostMatches = 20;

function Rows({ children, label }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className="flex flex-col">
      {children}
    </ul>
  );
}

const ActionRow = (props: RowProps) => (
  <li>
    <Row {...props} />
  </li>
);

/** Folders under a title, the first few until the person asks for all. */
function FolderGroup({
  title,
  note,
  folders,
  disabled,
  onChoose,
}: {
  title: string;
  note?: string;
  folders: readonly FoundFolder[];
  disabled: boolean;
  onChoose: (path: string) => void;
}) {
  const [all, setAll] = useState(false);
  if (!folders.length) return null;
  const now = Date.now();
  return (
    <section className="flex flex-col items-stretch">
      <SectionHeading level={3}>
        <PathText text={title} />
      </SectionHeading>
      {note && <p className="px-2.5 pb-1 text-small text-muted">{note}</p>}
      <Rows label={title}>
        {(all ? folders : folders.slice(0, shownAtFirst)).map((folder) => (
          <FolderRow
            key={folder.path}
            folder={folder}
            now={now}
            disabled={disabled}
            onChoose={onChoose}
          />
        ))}
      </Rows>
      {!all && folders.length > shownAtFirst && (
        <Button variant="quiet" size="small" className="self-start" onClick={() => setAll(true)}>
          Show all {folders.length}
        </Button>
      )}
    </section>
  );
}

function FolderRow({
  folder,
  now,
  disabled,
  onChoose,
}: {
  folder: FoundFolder;
  now: number;
  disabled: boolean;
  onChoose: (path: string) => void;
}) {
  return (
    <ActionRow
      icon={<Folder />}
      title={<Revealed text={folder.name} />}
      detail={
        <>
          <Revealed text={folder.shown} />
          {folder.used !== null && ` · ${dayText(folder.used, now)}`}
        </>
      }
      disabled={disabled}
      onClick={() => onChoose(folder.path)}
    />
  );
}

const descriptionOf = ({ description }: ListedRepository) =>
  description && <Revealed text={description} />;

/** What stands under a repository that was typed. */
function lookedUp(lookup: Lookup, machine: string, signInShown: boolean, opensExisting: boolean) {
  switch (lookup.state) {
    case "none":
      return undefined;
    case "looking":
      return "Looking it up…";
    case "found":
      return descriptionOf(lookup.repository);
    case "failed": {
      const { failure } = lookup;
      const missing = isMissing(failure);
      const invitation = opensExisting
        ? "You can open the existing folder."
        : missing
          ? "You can still try to clone it."
          : "You can still clone it.";
      const text = missing
        ? `${invitation} GitHub did not show this repository to ${inSentence(machine)}.`
        : signInShown && failure.code === errorCode.forgeSignedOut
          ? invitation
          : `${invitation} ${failure.message}`;
      return (
        <span className="block wrap-anywhere whitespace-normal">
          <Revealed text={text} />
        </span>
      );
    }
  }
}

function RepositoryRow({
  label,
  icon,
  detail,
  isPrivate,
  project,
  isCloning,
  disabled,
  onPress,
}: {
  label: string;
  icon?: ReactNode;
  detail?: ReactNode;
  /** Undefined while nobody said. */
  isPrivate?: boolean;
  project: string | undefined;
  isCloning: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const state = project !== undefined ? "Already added" : isCloning ? "Cloning…" : undefined;
  const access = isPrivate === undefined ? undefined : isPrivate ? "Private" : "Public";
  const end = [state, access].filter(Boolean).join(" · ");
  return (
    <ActionRow
      icon={icon ?? <GitHubMark />}
      disabled={disabled || isCloning}
      onClick={onPress}
      title={
        <>
          <span className="sr-only">{project === undefined ? "Clone" : "Open"}</span>{" "}
          <PathText text={label} />
          {end && <span className="sr-only">, {end}</span>}
        </>
      }
      detail={detail}
      end={end && <span aria-hidden>{end}</span>}
    />
  );
}

const rowButtons = (list: HTMLElement | null) => [
  ...(list?.querySelectorAll<HTMLButtonElement>("li button:not(:disabled)") ?? []),
];

/** One field for the name of a folder or of a repository, and what it finds. */
export function FindProject({
  field,
  text,
  setText,
  places,
  projects,
  forNewSession,
  problem,
  disabled,
  onFolder,
  onProject,
  onRepository,
  onElsewhere,
  onNewFolder,
  onMake,
}: {
  field: RefObject<HTMLInputElement | null>;
  text: string;
  setText: (text: string) => void;
  places: ReturnType<typeof useProjectPlaces>;
  projects: readonly Project[];
  forNewSession: boolean;
  problem: string | null;
  disabled: boolean;
  onFolder: (path: string) => void;
  onProject: (id: string) => void;
  onRepository: (url: string, name: string) => void;
  onElsewhere: () => void;
  /** Absent where the server cannot make folders. */
  onNewFolder?: () => void;
  onMake?: (make: MakesFolder["make"]) => void;
}) {
  const source = useSource();
  const machine = useMachineName() ?? "this connection";
  const { terminal } = usePlaces(source.machineId ?? "local");
  const snapshot = useClones();
  const list = useRef<HTMLDivElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const id = useId();
  useLayoutEffect(() => field.current?.focus(), [field]);

  const typed = withoutCloneCommand(text);
  const hidden = new Set(
    projects
      .filter((row) => (forNewSession && row.archived) || row.withoutFolder)
      .map((row) => row.id),
  );
  const visible = (id?: string) => id === undefined || !hidden.has(id);
  const typedFolders = useTypedFolders(typed);
  const paths = typedFolders?.folders.filter((row) => visible(row.project)) ?? [];
  const address = typedFolders || typed === "" ? null : repositoryAddress(typed);
  const offered = address && "url" in address ? address : null;
  const isOther = offered !== null && offered.gitHub === null;
  const words = typedFolders || isOther || (address && "error" in address) ? "" : typed;
  const lists = useOffersRepositories();
  const read = useRepositories(!disabled && lists && words !== "", words);
  const refusal = words !== "" && read.refusal ? readingOf(read.refusal) : null;
  const lookup = useRepositoryLookup(offered?.gitHub ?? null, read.repositories);
  const projectOf = useProjectOf(!disabled && lists && typed !== "");
  const cloning = snapshot.clones.flatMap((one) => {
    const from = one.state === "running" ? repositoryAddress(one.url) : null;
    return from && "url" in from ? [from.label.toLowerCase()] : [];
  });
  const canClone = snapshot.current && !disabled;

  const matches = words ? matchingByName(places.all, words).slice(0, mostMatches) : [];
  const { compare } = useFolderOrder();
  const added = words
    ? matchingByName(
        projects
          .filter((row) => visible(row.id))
          .map(({ id: project, name, path }) => ({ id: project, name, shown: path })),
        words,
      )
        .sort(compare)
        .slice(0, mostMatches)
    : [];
  const own = read.repositories.filter(
    (one) =>
      visible(projectOf(one)) &&
      repositoryLabel(one).toLowerCase() !== offered?.label.toLowerCase(),
  );
  const { name: folderName } = checkFolderName(offered ? "" : words);
  const folder = useMakesFolder(onMake ? folderName : null, { shown: places.usual });
  const makes =
    folder.isKnown || !matches.some(({ name }) => name === folderName) ? folder.name : null;
  const wrong =
    problem ?? (address && "error" in address ? address.error : undefined) ?? typedFolders?.problem;
  const showRepository = offered !== null && visible(projectOf(offered.gitHub));
  const found = matches.length + added.length + own.length + paths.length > 0 || showRepository;
  const status =
    typed === ""
      ? places.isLooking
        ? "Looking for folders…"
        : null
      : typedFolders?.isLooking
        ? "Looking…"
        : words && lists && (read.loading || read.searching) && !read.refusal
          ? "Searching…"
          : !found && !wrong
            ? typedFolders
              ? "There is no such folder."
              : "No folder or repository of yours has that name."
            : null;

  function moveInList(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = rowButtons(list.current);
    const at = rows.indexOf(event.target as HTMLButtonElement);
    if (at === -1 && (event.target !== field.current || event.key === "ArrowUp")) return;
    event.preventDefault();
    const next = at + (event.key === "ArrowDown" ? 1 : -1);
    if (next < 0) field.current?.focus();
    else rows[next]?.focus();
  }

  function onFieldKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.defaultPrevented || event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (typed !== "") rowButtons(results.current)[0]?.click();
  }

  const ownRow = (repository: ListedRepository) => {
    const label = repositoryLabel(repository);
    const project = projectOf(repository);
    return (
      <RepositoryRow
        key={label}
        label={label}
        detail={descriptionOf(repository)}
        isPrivate={repository.private}
        project={project}
        isCloning={cloning.includes(label.toLowerCase())}
        disabled={!canClone}
        onPress={() =>
          project === undefined
            ? onRepository(`https://github.com/${label}.git`, repository.name)
            : onProject(project)
        }
      />
    );
  };

  const project = projectOf(offered?.gitHub ?? null);
  const opensExisting = lookup.state === "failed" && project !== undefined;
  const offeredRow = () => {
    if (!offered) return null;
    const repository = lookup.state === "found" ? lookup.repository : undefined;
    return (
      <RepositoryRow
        label={repository ? repositoryLabel(repository) : offered.label}
        icon={offered.gitHub ? undefined : <GitBranch />}
        detail={lookedUp(lookup, machine, refusal?.state === "signed-out", opensExisting)}
        isPrivate={repository?.private}
        project={project}
        isCloning={cloning.includes(offered.label.toLowerCase())}
        disabled={!canClone}
        onPress={() =>
          project === undefined ? onRepository(offered.url, offered.folder) : onProject(project)
        }
      />
    );
  };

  const elsewhere = (
    <Rows label="More places">
      <ActionRow
        icon={<House />}
        title={`Look elsewhere on ${machine}`}
        disabled={disabled}
        onClick={onElsewhere}
      />
      {onNewFolder && typed === "" && (
        <ActionRow
          icon={<FolderPlus />}
          title="New folder"
          disabled={disabled}
          onClick={onNewFolder}
        />
      )}
    </Rows>
  );

  return (
    <div className="flex flex-col gap-3" onKeyDown={moveInList}>
      {(offered || own.length > 0) && <CloneNotice />}
      <div className="flex flex-col gap-1.5">
        <Input
          ref={field}
          id={id}
          autoComplete="off"
          spellCheck={false}
          value={text}
          aria-label="A folder, or owner/name on GitHub"
          placeholder="A folder, or owner/name on GitHub"
          aria-invalid={!!wrong}
          aria-describedby={wrong ? `${id}-problem` : undefined}
          onChange={(event) => setText(event.currentTarget.value)}
          onKeyDown={onFieldKey}
        />
        <p
          id={`${id}-problem`}
          role="alert"
          className="text-small text-error wrap-anywhere empty:hidden"
        >
          {wrong && <PathText text={wrong} />}
        </p>
      </div>
      <div ref={list} className="-mx-2.5 flex h-96 flex-col gap-2 overflow-y-auto">
        <div ref={results} className="flex flex-col gap-2 empty:hidden">
          {showRepository && (
            <section>
              <SectionHeading level={3}>
                {opensExisting ? (
                  "Repository"
                ) : (
                  <>
                    Clone into <PathText text={lists ? places.usual : "~"} />
                  </>
                )}
              </SectionHeading>
              <Rows label="Repository">{offeredRow()}</Rows>
            </section>
          )}
          {typed === "" && (
            <>
              <FolderGroup
                title={places.beforeTitle}
                folders={places.before}
                disabled={disabled}
                onChoose={onFolder}
              />
              <FolderGroup
                title={places.usual}
                folders={places.inUsual}
                disabled={disabled}
                onChoose={onFolder}
              />
              <FolderGroup
                title={inWindowsTitle}
                note={inWindowsNote}
                folders={places.windows.folders}
                disabled={disabled}
                onChoose={onFolder}
              />
            </>
          )}
          {(matches.length > 0 || added.length > 0) && (
            <section>
              <SectionHeading level={3}>Folders</SectionHeading>
              <Rows label="Folders">
                {matches.map((folder) => (
                  <FolderRow
                    key={folder.path}
                    folder={folder}
                    now={Date.now()}
                    disabled={disabled}
                    onChoose={onFolder}
                  />
                ))}
                {added.map((project) => (
                  <ActionRow
                    key={project.id}
                    icon={<Folder />}
                    title={<Revealed text={project.name} />}
                    detail={<Revealed text={project.shown} />}
                    end="Already added"
                    disabled={disabled}
                    onClick={() => onProject(project.id)}
                  />
                ))}
              </Rows>
            </section>
          )}
          {paths.length > 0 && (
            <Rows label="Folders">
              {paths.slice(0, mostMatches).map((folder) => (
                <ActionRow
                  key={folder.path}
                  icon={<Folder />}
                  title={<Revealed text={folder.name} />}
                  detail={<Revealed text={folder.path} />}
                  end={
                    folder.project !== undefined
                      ? "Already added"
                      : folder.readable
                        ? undefined
                        : "No access"
                  }
                  disabled={disabled || !folder.readable}
                  onClick={() =>
                    folder.project === undefined ? onFolder(folder.path) : onProject(folder.project)
                  }
                />
              ))}
            </Rows>
          )}
          {words !== "" && !read.refusal && own.length > 0 && (
            <section>
              <SectionHeading level={3}>Your repositories</SectionHeading>
              <Rows label="Your repositories">{own.map(ownRow)}</Rows>
              {!read.complete && !read.searching && (
                <p className="px-2.5 py-1 text-small text-muted">
                  Not every match is shown. Type more of the name.
                </p>
              )}
            </section>
          )}
        </div>
        <p role="status" className="px-2.5 py-1 text-small text-muted empty:hidden">
          {status}
        </p>
        {(read.problem ?? (typed === "" ? places.problem : undefined)) && (
          <p role="alert" className="px-2.5 text-small text-error">
            <PathText text={read.problem?.message ?? places.problem!} />
          </p>
        )}
        {makes !== null && (
          <Rows label="New folder">
            <ActionRow
              icon={<FolderPlus />}
              title={
                <>
                  Make a new folder <PathText text={makes} />
                </>
              }
              detail={<PathText text={entryPath(places.usual, makes)} />}
              disabled={disabled}
              onClick={() => onMake!(folder.make)}
            />
          </Rows>
        )}
        {elsewhere}
        {refusal && (
          <div className="flex flex-col gap-2 px-2.5 pt-2">
            <GitHubStep
              reading={refusal}
              signedOutMessage={`GitHub is signed out on ${inSentence(machine)}. You can clone public repositories without signing in.`}
              place={terminal}
              check={() => read.read()}
            />
          </div>
        )}
      </div>
      <AlsoOn disabled={disabled} />
    </div>
  );
}
