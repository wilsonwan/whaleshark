import { newProjectsFolder, repositoryAddress, type ListedRepository } from "@whaleshark/protocol";
import { Lock } from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { PathText } from "../git";
import { GitHubSignInHost, GitHubStep, usePlaces } from "../github";
import { useMachineName } from "../machines";
import {
  checkClone,
  type Clone,
  type CloneInput,
  entryPath,
  type Failure,
  ready,
  unknownClone,
  useClones,
  useConnection,
  useSource,
} from "../sessions";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { FoldButton } from "../ui/FoldedRow";
import { Input } from "../ui/Input";
import { Revealed } from "../ui/Revealed";
import { Row } from "../ui/Row";
import { useAlsoOn } from "./also-on";
import { AlsoOn, useOtherComputers } from "./AlsoOn";
import { bringTo } from "./bringing";
import { ComingTo } from "./ProjectComputers";
import { CloneItem, CloneNotice } from "./Clones";
import { beginClone, goToProject, watchClone } from "./followed-clones";
import { useOffersRepositories } from "./new-folder";
import { readingOf, repositoryLabel, useProjectOf, useRepositories } from "./repositories";

type Problems = Partial<Record<"address" | "name" | "parent" | "form", string>>;

function problemsOf({ code, message }: Failure): Problems {
  switch (code) {
    case "invalid_url":
      return { address: message };
    case "already_exists":
      return { name: message };
    case "not_found":
    case "not_a_folder":
    case "permission_denied":
    case "not_allowed":
      return { parent: message };
    default:
      return { form: message };
  }
}

function Problem({ id, message }: { id?: string; message?: string | null }) {
  return message ? (
    <p id={id} role="alert" className="text-small text-error wrap-anywhere">
      <PathText text={message} />
    </p>
  ) : null;
}

type Browser = (
  parent: string | undefined,
  pick: (path?: string) => void,
  focus: RefObject<HTMLButtonElement | null>,
) => ReactNode;

/** Where the clone goes, closed until a person wants to change it. */
function Where({
  open,
  toggle,
  place,
  name,
  usualName,
  serverChooses,
  problems,
  disabled,
  setName,
  setPlace,
  choosing,
  setChoosing,
  browser,
}: {
  open: boolean;
  toggle: () => void;
  place: string;
  name: string;
  usualName: string;
  serverChooses: boolean;
  problems: Problems;
  disabled: boolean;
  setName: (name: string) => void;
  setPlace: (path: string) => void;
  choosing: boolean;
  setChoosing: (choosing: boolean) => void;
  browser: Browser;
}) {
  const id = useId();
  const change = useRef<HTMLButtonElement>(null);
  const folder = name || usualName;
  return (
    <div className="flex flex-col gap-2">
      <FoldButton expanded={open} controls={`${id}-where`} icon={null} onToggle={toggle}>
        <span>
          Where <span className="sr-only">it goes: </span>
          <span className="ml-1 font-code text-code whitespace-pre-wrap text-muted">
            <PathText text={place && folder ? entryPath(place, folder) : place || "Loading…"} />
          </span>
        </span>
      </FoldButton>
      <div id={`${id}-where`} hidden={!open} className="ml-6 flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-small">In the folder</span>
          <span className="min-w-0 flex-1 font-code text-code whitespace-pre-wrap wrap-anywhere">
            <PathText text={place || "Loading…"} />
          </span>
          <Button
            ref={change}
            aria-label="Change the folder it goes in"
            aria-describedby={problems.parent ? `${id}-parent` : undefined}
            disabled={disabled}
            onClick={() => setChoosing(true)}
          >
            Change…
          </Button>
        </div>
        <Problem id={`${id}-parent`} message={problems.parent} />
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-name`} className="text-small font-medium">
            Folder name
          </label>
          <Input
            id={`${id}-name`}
            mono
            autoComplete="off"
            spellCheck={false}
            value={name}
            placeholder={usualName || "The name of the repository"}
            aria-invalid={!!problems.name}
            aria-describedby={problems.name ? `${id}-name-problem` : `${id}-name-help`}
            onChange={(event) => setName(event.currentTarget.value)}
          />
          <Problem id={`${id}-name-problem`} message={problems.name} />
          <p id={`${id}-name-help`} className="text-small text-muted">
            {serverChooses
              ? "Leave it empty to use the repository's name. If that is taken, a number is added."
              : "Leave it empty to use the repository's name."}
          </p>
        </div>
      </div>
      {choosing &&
        browser(
          place === newProjectsFolder ? undefined : place || undefined,
          (path) => {
            if (path !== undefined) setPlace(path);
            setChoosing(false);
          },
          change,
        )}
    </div>
  );
}

function RepositoryRow({
  repository,
  project,
  cloning,
  disabled,
  onPress,
}: {
  repository: ListedRepository;
  project: string | undefined;
  cloning: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const label = repositoryLabel(repository);
  return (
    <li>
      <Row
        className="group"
        disabled={disabled || cloning}
        onClick={onPress}
        title={
          <>
            <span className="sr-only">{project === undefined ? "Clone " : "Open "}</span>
            {label}
            {repository.private && <span className="sr-only">, private</span>}
            {project !== undefined && <span className="sr-only">, already a project</span>}
            {cloning && <span className="sr-only">, being cloned</span>}
          </>
        }
        detail={repository.description ? <Revealed text={repository.description} /> : undefined}
        end={
          <>
            {project !== undefined && (
              <span aria-hidden>
                <Badge variant="accent">Already a project</Badge>
              </span>
            )}
            {cloning && <span aria-hidden>Cloning…</span>}
            {project === undefined && !cloning && (
              <span
                aria-hidden
                className="font-medium text-primary opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
              >
                Clone
              </span>
            )}
            {repository.private && <Lock aria-hidden className="size-3.5" strokeWidth={1.75} />}
          </>
        }
      />
    </li>
  );
}

const rowButtons = (list: HTMLElement | null) => [
  ...(list?.querySelectorAll<HTMLButtonElement>("li button:not(:disabled)") ?? []),
];

/** Chooses a repository from GitHub, or takes the address of any other, and clones it. */
export function GitHubForm({
  active,
  home,
  homeFailure,
  field,
  lock,
  browser,
}: {
  active: boolean;
  home: string | null;
  homeFailure: string | null;
  field: RefObject<HTMLInputElement | null>;
  lock: (busy: boolean) => void;
  browser: Browser;
}) {
  const source = useSource();
  const live = ready(useConnection());
  const alsoOn = useAlsoOn(useOtherComputers());
  const snapshot = useClones();
  const machine = useMachineName() ?? "this connection";
  const { terminal } = usePlaces(source.machineId ?? "local");
  const lists = useOffersRepositories();
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  const [text, setText] = useState("");
  const [parent, setParent] = useState<string>();
  const [name, setName] = useState("");
  const [whereOpen, setWhereOpen] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [problems, setProblems] = useState<Problems>({});
  const [follow, setFollow] = useState<{ id: string; revision: number; failed?: Clone }>();

  const typed = text.trim();
  const address = repositoryAddress(text);
  const offered = address && "url" in address ? address : null;
  const query = address === null ? typed : offered?.label === typed ? typed : "";
  const wanted = active && live && lists;
  const read = useRepositories(wanted, query);
  const projectOf = useProjectOf(wanted);
  const place = parent ?? (lists ? newProjectsFolder : (home ?? ""));
  const canStart = live && snapshot.current && !starting;

  const job = snapshot.clones.find((one) => one.id === follow?.id) ?? follow?.failed;
  if (follow && !follow.failed) {
    if (job?.state === "failed") setFollow({ ...follow, failed: job });
    else if (job?.state === "cancelled") setFollow(undefined);
    else if (!job && snapshot.current && snapshot.revision > follow.revision) {
      setFollow(undefined);
      setProblems({ form: unknownClone });
    }
  }

  useLayoutEffect(() => lock(starting || choosing), [lock, starting, choosing]);
  const wasActive = useRef(active);
  useLayoutEffect(() => {
    if (active && !wasActive.current) field.current?.focus();
    wasActive.current = active;
  }, [active, field]);
  const following = follow?.id;
  useEffect(() => {
    if (active && following) return watchClone(following);
  }, [active, following]);

  const running = snapshot.clones.flatMap((one) => {
    const from = one.state === "running" ? repositoryAddress(one.url) : null;
    return from && "url" in from ? [from.label.toLowerCase()] : [];
  });

  async function clone(url: string, usualName: string) {
    if (!canStart) return;
    const chosen = {
      ...(parent !== undefined && { parent }),
      ...(name !== "" && { name }),
    };
    const input: CloneInput = lists
      ? { url, ...chosen }
      : { url, parent: place, name: usualName, ...chosen };
    const checked = checkClone(input);
    const wrong: Problems = checked.input
      ? {}
      : {
          address: checked.urlError ?? undefined,
          name: checked.nameError ?? undefined,
          parent: checked.parentError ? (homeFailure ?? checked.parentError) : undefined,
        };
    setProblems(wrong);
    if (wrong.name || wrong.parent) setWhereOpen(true);
    if (!checked.input) return;
    setStarting(true);
    const begun = await beginClone(source, checked.input);
    setStarting(false);
    if (begun.ok) bringTo(alsoOn.chosen, { name: usualName, address: url });
    if (begun.ok) return setFollow({ id: begun.value, revision: source.getClones().revision });
    const refused = problemsOf(begun.failure);
    setProblems(refused);
    if (refused.name || refused.parent) setWhereOpen(true);
  }

  const offeredProject = offered ? projectOf(offered.gitHub) : undefined;
  const takeOffered = () => {
    if (!offered) return;
    if (offeredProject !== undefined) goToProject(offeredProject, source);
    else void clone(offered.url, offered.folder);
  };

  function moveInList(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = rowButtons(list.current);
    const at = rows.indexOf(event.target as HTMLButtonElement);
    if (at === -1 && event.target !== field.current) return;
    const next = at + (event.key === "ArrowDown" ? 1 : -1);
    if (at === -1 && event.key === "ArrowUp") return;
    event.preventDefault();
    if (next < 0) field.current?.focus();
    else rows[next]?.focus();
  }

  function onFieldKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (offered) takeOffered();
    else rowButtons(list.current)[0]?.focus();
  }

  if (!active) return null;
  if (starting && !follow)
    return (
      <p role="status" className="py-2 text-muted">
        Starting the clone…
      </p>
    );
  if (follow)
    return (
      <GitHubSignInHost>
        <div className="flex flex-col gap-3 py-2">
          {job ? (
            <CloneItem
              job={job}
              className="rounded-card bg-fill p-3"
              onAgain={(again) => setFollow({ id: again, revision: source.getClones().revision })}
            >
              <Button
                size="small"
                onClick={() => {
                  source.dismissClone(job.id);
                  setFollow(undefined);
                }}
              >
                Back
              </Button>
            </CloneItem>
          ) : (
            <p role="status" className="text-muted">
              Starting the clone…
            </p>
          )}
          {job && <ComingTo address={job.url} />}
          {job?.state !== "failed" && (
            <p className="text-small text-muted">
              You can close this window. The clone goes on, and the project is chosen for a new
              session when it is done.
            </p>
          )}
        </div>
      </GitHubSignInHost>
    );

  const rows = read.repositories.filter(
    (one) => repositoryLabel(one).toLowerCase() !== offered?.label.toLowerCase(),
  );
  const addressProblem =
    problems.address ?? (address && "error" in address ? address.error : undefined);
  const showsList = lists && (address === null || query !== "");

  return (
    <GitHubSignInHost>
      <div className="flex flex-col gap-3 wrap-anywhere" onKeyDown={moveInList}>
        <CloneNotice />
        <div className="flex flex-col gap-1.5">
          <label htmlFor={id} className="text-small font-medium">
            {lists ? "Search your repositories, or paste an address" : "Address of the repository"}
          </label>
          <Input
            ref={field}
            id={id}
            autoComplete="off"
            spellCheck={false}
            value={text}
            placeholder="https://github.com/owner/name"
            aria-invalid={!!addressProblem}
            aria-describedby={addressProblem ? `${id}-problem` : undefined}
            onChange={(event) => {
              setText(event.currentTarget.value);
              setProblems({});
            }}
            onKeyDown={onFieldKey}
          />
          <Problem id={`${id}-problem`} message={addressProblem} />
        </div>
        {offered && (
          <div className="flex flex-wrap items-center gap-2 rounded-card bg-fill py-2 pr-2 pl-3.5">
            <span className="min-w-40 flex-1">
              <PathText text={offered.label} />
              {offeredProject !== undefined && (
                <span className="block text-small text-muted">
                  Already a project on <PathText text={machine} />
                </span>
              )}
            </span>
            <Button variant="primary" disabled={!canStart} onClick={takeOffered}>
              {offeredProject === undefined ? "Clone" : "Open"}
            </Button>
          </div>
        )}
        <Problem message={problems.form} />
        <AlsoOn disabled={!canStart} />
        {showsList &&
          (read.refusal ? (
            <div className="flex flex-col gap-2 rounded-card border border-line p-3.5">
              {read.refusal.code === "forge_signed_out" && (
                <p>
                  Sign in to GitHub to choose from your repositories. A public one can be cloned by
                  its address without that.
                </p>
              )}
              <GitHubStep
                reading={readingOf(read.refusal)}
                place={terminal}
                check={() => read.read()}
              />
            </div>
          ) : (
            <div className="flex flex-col overflow-hidden rounded-card border border-line">
              <div className="h-72 overflow-y-auto p-1">
                <ul ref={list} aria-label="Your repositories" aria-busy={read.loading}>
                  {rows.map((repository) => {
                    const label = repositoryLabel(repository);
                    const project = projectOf(repository);
                    return (
                      <RepositoryRow
                        key={label}
                        repository={repository}
                        project={project}
                        cloning={running.includes(label.toLowerCase())}
                        disabled={!canStart}
                        onPress={() => {
                          if (project !== undefined) goToProject(project, source);
                          else void clone(`https://github.com/${label}.git`, repository.name);
                        }}
                      />
                    );
                  })}
                </ul>
                <p role="status" className="px-2.5 py-1.5 text-small text-muted empty:hidden">
                  {read.loading
                    ? "Loading your repositories…"
                    : read.searching
                      ? "Searching…"
                      : rows.length > 0 || offered
                        ? null
                        : query === ""
                          ? "This GitHub account has no repositories yet. Paste the address of any other one above."
                          : "No repository of yours matches. Paste the address of any other one above."}
                </p>
                {!read.complete && !read.searching && (
                  <p className="px-2.5 py-1.5 text-small text-muted">
                    Not every match is shown. Type more of the name.
                  </p>
                )}
                <div className="px-2.5 empty:hidden">
                  <Problem message={read.problem?.message} />
                </div>
                {read.more && (
                  <Button
                    variant="quiet"
                    size="small"
                    disabled={read.adding}
                    onClick={() => void read.more?.()}
                  >
                    {read.adding ? "Loading…" : "Show more"}
                  </Button>
                )}
              </div>
            </div>
          ))}
        <Where
          open={whereOpen}
          toggle={() => setWhereOpen(!whereOpen)}
          place={place}
          name={name}
          usualName={offered?.folder ?? ""}
          serverChooses={lists}
          problems={problems}
          disabled={!live}
          setName={(next) => {
            setName(next);
            setProblems({});
          }}
          setPlace={(path) => {
            setParent(path);
            setProblems({});
          }}
          choosing={choosing}
          setChoosing={setChoosing}
          browser={browser}
        />
      </div>
    </GitHubSignInHost>
  );
}
