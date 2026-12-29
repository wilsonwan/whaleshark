import { windowsDrivePath } from "@whaleshark/protocol";
import { ArrowUp, Folder, FolderOpen, House, Link2 } from "lucide-react";
import {
  useEffectEvent,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  useLayoutEffect,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { useDesktop } from "../connection";
import { localMachine } from "../desktop";
import { PathText, plainText } from "../git";
import { useGitFolderSearch } from "./git-folder-search";
import { gitFolderRowClass, GitFolderRows, inWindowsNote, inWindowsTitle } from "./GitFolderRows";
import {
  ready,
  type Project,
  useSource,
  useSourceState,
  useConnection,
  entryPath,
  type FolderEntry,
  type FolderListing,
} from "../sessions";
import { useMachineName } from "../machines";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Dialog, DialogClose } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Switch } from "../ui/Switch";

export const loadingDelayMs = 250;
const followTypingMs = 300;

/**
  The parent of a path as typed, for "Up" after a listing of it failed. Null at `/`, and for a
  path that is neither absolute nor starts with `~`.
*/
export function typedParent(path: string): string | null {
  const trimmed = path.length > 1 ? path.replace(/\/+$/, "") : path;
  if (trimmed === "" || trimmed === "/") return null;
  if (trimmed === "~") return "~/..";
  if (!trimmed.startsWith("/") && !trimmed.startsWith("~/")) return null;
  const cut = trimmed.lastIndexOf("/");
  if (cut === 0) return "/";
  if (cut === 1 && trimmed.startsWith("~/")) return "~";
  return trimmed.slice(0, cut);
}

/**
  Where the list goes while a path is typed: the folder itself when the path ends in `/`, otherwise
  its parent with the named folder picked. Null for a path that is neither absolute nor starts
  with `~`.
*/
export function typedPlace(path: string): { folder: string; pick?: string } | null {
  if (!path.startsWith("/") && !path.startsWith("~")) return null;
  if (path === "~" || path.endsWith("/")) return { folder: path };
  const folder = typedParent(path);
  if (folder === null) return null;
  return { folder, pick: path.slice(path.lastIndexOf("/") + 1) };
}

/** The accessible name of a row: its name and the marks that apply. */
export function rowName(entry: FolderEntry): string {
  return [
    plainText(entry.name),
    entry.link && "link",
    entry.git && "Git repository",
    entry.project !== undefined && "already added",
    !entry.readable && "no access",
  ]
    .filter(Boolean)
    .join(", ");
}

interface Snapshot {
  field: string;
  selected: string | null;
}

interface Pending {
  path: string | undefined;
  fill: boolean;
  snapshot: Snapshot;
  pick?: string;
}

interface Shown {
  location: string;
  listing: FolderListing | null;
  failure: string | null;
}

const noSubscription = () => () => {};

/** Browses the folders of a computer, to add one, to pick one or to set where worktrees go. */
export function FolderDialog({
  open,
  onClose,
  worktree = false,
  picker,
  onAdded,
}: {
  open: boolean;
  onClose: () => void;
  worktree?: boolean;
  picker?: {
    title: string;
    parent?: string;
    useField?: boolean;
    acceptPath?: boolean;
    description?: string;
    /** May say why the folder cannot be taken, which then stands below the path. */
    choose: (path?: string) => void | Promise<string | undefined>;
    focus: RefObject<HTMLElement | null>;
  };
  /** Makes the chosen folder a project, and hears of it. */
  onAdded?: (project: Project) => void;
}) {
  const source = useSource();
  const connection = useConnection();
  const machine = useMachineName() ?? "this connection";
  const scoped = !!source.forMachine && !worktree;
  const live = !scoped || ready(connection);
  const { linux } = useDesktop();
  const windows =
    linux && connection.source === "server" && connection.state.machine === localMachine
      ? linux
      : undefined;
  const link =
    scoped && connection.source === "server" && connection.state.state === "connected"
      ? connection.state.connection
      : null;
  const target = useSyncExternalStore(
    open && onAdded ? source.subscribeClones : noSubscription,
    () => source.getClones().target,
  );
  const [owner] = useState({ source, target });
  const abandoned = source !== owner.source || target !== owner.target;
  const projects = useSourceState()?.projects.filter(
    (project) => !source.forMachine || project.machine === source.machineId,
  );
  const { windows: inWindows } = useGitFolderSearch(open && !!onAdded, projects ?? []);
  const listId = useId();
  const fieldId = useId();
  const list = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<Shown>({ location: "~", listing: null, failure: null });
  const [hidden, setHidden] = useState(false);
  const [typed, setTyped] = useState<{ folder: string; pick?: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [showLoading, setShowLoading] = useState(false);
  const [selected, setSelectedState] = useState<string | null>(null);
  const [field, setFieldState] = useState("");
  const fieldNow = useRef("");
  const selectedNow = useRef<string | null>(null);
  const pending = useRef<Pending | null>(null);
  const [adding, setAdding] = useState(false);
  const [addFailure, setAddFailure] = useState<string | null>(null);
  const generation = useRef(0);
  const mounted = useRef(true);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!loading) {
      setShowLoading(false);
      return;
    }
    const timer = setTimeout(() => setShowLoading(true), loadingDelayMs);
    return () => clearTimeout(timer);
  }, [loading]);

  const changeField = (text: string) => {
    fieldNow.current = text;
    setFieldState(text);
    setAddFailure(null);
    setTyped(null);
  };
  const setSelected = (path: string | null) => {
    selectedNow.current = path;
    setSelectedState(path);
  };

  async function browse(
    path: string | undefined,
    fill = false,
    showHidden = hidden,
    snapshot: Snapshot = { field: fieldNow.current, selected: selectedNow.current },
    pick?: string,
  ) {
    if (!live) return;
    const asked = ++generation.current;
    pending.current = { path, fill, snapshot, pick };
    setLoading(true);
    const before = source.getConnection();
    const outcome = await source.listFolder(
      path === undefined ? { hidden: showHidden } : { path, hidden: showHidden },
    );
    if (
      !mounted.current ||
      asked !== generation.current ||
      (!worktree && owner.target !== source.getClones().target)
    )
      return;
    const after = source.getConnection();
    if (scoped && !ready(after)) return;
    pending.current = null;
    setLoading(false);
    if (
      !worktree &&
      before.source === "server" &&
      before.state.state === "connected" &&
      (after.source !== "server" ||
        after.state.state !== "connected" ||
        after.state.connection !== before.state.connection)
    ) {
      setShown({
        location: path ?? "~",
        listing: null,
        failure: "The connection changed. List the folder again.",
      });
      return;
    }
    const untouched =
      fieldNow.current === snapshot.field && selectedNow.current === snapshot.selected;
    if (untouched) setSelected(null);
    if (outcome.ok) {
      setShown({ location: outcome.value.path, listing: outcome.value, failure: null });
      if (fill && untouched) changeField(outcome.value.path);
      const picked = outcome.value.entries.find((entry) => entry.name === pick && entry.readable);
      if (picked && untouched) setSelected(entryPath(outcome.value.path, picked.name));
    } else {
      setShown({ location: path ?? "~", listing: null, failure: outcome.failure.message });
    }
  }

  const browseOnOpen = useEffectEvent(() => {
    const going = pending.current;
    if (going) void browse(going.path, going.fill, hidden, going.snapshot, going.pick);
    else
      void browse(
        shown.listing?.path ?? (shown.location === "~" ? picker?.parent : shown.location),
        picker?.acceptPath,
      );
  });
  const followTyped = useEffectEvent((place: { folder: string; pick?: string }) => {
    void browse(place.folder, false, hidden, undefined, place.pick);
  });
  function invalidateListing() {
    generation.current++;
  }
  useEffect(() => {
    if (!open || !live) return;
    browseOnOpen();
    return invalidateListing;
  }, [open, live, link]);
  useEffect(() => {
    if (!open || !live || typed === null) return;
    const timer = setTimeout(() => {
      setTyped(null);
      followTyped(typed);
    }, followTypingMs);
    return () => clearTimeout(timer);
  }, [open, live, link, hidden, typed]);

  const { listing, failure, location } = shown;
  const entries = failure === null ? (listing?.entries ?? []) : [];
  const enabled = entries.filter((entry) => entry.readable);
  const up = failure !== null ? typedParent(location) : listing ? listing.parent : null;

  const pathOf = (entry: FolderEntry) => entryPath(listing!.path, entry.name);
  const optionId = (index: number) => `${listId}-option-${index}`;
  const selectedIndex = entries.findIndex((entry) => pathOf(entry) === selected);
  const selectedId = selectedIndex === -1 ? undefined : optionId(selectedIndex);
  useEffect(() => {
    if (selectedId) document.getElementById(selectedId)?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId, listing]);

  function select(entry: FolderEntry) {
    if (!live || !entry.readable) return;
    setSelected(pathOf(entry));
    changeField(pathOf(entry));
  }

  function openEntry(entry: FolderEntry) {
    if (!live || !entry.readable) return;
    select(entry);
    void browse(pathOf(entry), true);
  }

  async function chooseWindowsFolder() {
    const reply = await windows?.folder();
    if (!reply || !mounted.current) return;
    if ("message" in reply) return setAddFailure(reply.message);
    setTyped(null);
    void browse(reply.path, true);
  }

  const goUp = () => {
    setTyped(null);
    if (up !== null) void browse(up, picker?.acceptPath);
  };
  const goHome = () => {
    setTyped(null);
    void browse(undefined, picker?.acceptPath);
  };

  function switchHidden(next: boolean) {
    setHidden(next);
    const going = pending.current;
    if (going) void browse(going.path, going.fill, next, going.snapshot, going.pick);
    else void browse(failure === null && listing ? listing.path : location, false, next);
  }

  function onListKey(event: KeyboardEvent<HTMLDivElement>) {
    if (!live) return;
    const at = enabled.findIndex((entry) => pathOf(entry) === selected);
    let next: FolderEntry | undefined;
    if ((event.key === "ArrowUp" && event.altKey) || event.key === "Backspace") {
      event.preventDefault();
      goUp();
      return;
    }
    switch (event.key) {
      case "ArrowDown":
        next = at === -1 ? enabled[0] : enabled[Math.min(at + 1, enabled.length - 1)];
        break;
      case "ArrowUp":
        next = at === -1 ? enabled[0] : enabled[Math.max(at - 1, 0)];
        break;
      case "Home":
        next = enabled[0];
        break;
      case "End":
        next = enabled.at(-1);
        break;
      case "ArrowRight":
        if (picker?.acceptPath && enabled[at]) {
          event.preventDefault();
          openEntry(enabled[at]);
        }
        return;
      case "Enter": {
        event.preventDefault();
        if (picker?.acceptPath && field && !adding) {
          void pick(field);
          return;
        }
        const entry = enabled[at];
        if (entry) openEntry(entry);
        return;
      }
      default:
        return;
    }
    event.preventDefault();
    if (next) select(next);
  }

  const fieldIsProject =
    listing !== null &&
    failure === null &&
    ((listing.project !== undefined && field === listing.path) ||
      listing.entries.some((entry) => entry.project !== undefined && pathOf(entry) === field));

  async function add() {
    setAdding(true);
    if (worktree) {
      const result = await source.updateSettings({ worktreeFolder: field });
      if (!mounted.current) return;
      setAdding(false);
      if (result.ok) onClose();
      else setAddFailure(result.failure.message);
      return;
    }
    const outcome = await source.addProject(field);
    if (!mounted.current || owner.target !== source.getClones().target) return;
    setAdding(false);
    if (outcome.ok) {
      onAdded?.(outcome.value);
    } else setAddFailure(outcome.failure.message);
  }

  async function pick(path: string) {
    const answer = picker?.choose(path);
    if (!answer) return;
    setAdding(true);
    const problem = await answer;
    if (!mounted.current) return;
    setAdding(false);
    if (problem) setAddFailure(problem);
  }

  let message: string | null = null;
  if (failure !== null) message = failure;
  else if (listing && entries.length === 0) {
    message = hidden ? "No folders here" : "No folders here. Hidden folders are not shown.";
  }

  if (abandoned && !worktree) return null;
  const browser = (
    <>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={fieldId} className="text-small font-medium">
          Folder
        </label>
        <Input
          id={fieldId}
          mono
          value={field}
          spellCheck={false}
          autoComplete="off"
          aria-describedby={addFailure === null ? undefined : `${fieldId}-failure`}
          onChange={(event) => {
            const text = event.currentTarget.value;
            changeField(text);
            setTyped(typedPlace(text));
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            if (field !== "") {
              setTyped(null);
              if (picker?.acceptPath && live && !adding) void pick(field);
              else void browse(field, true);
            }
          }}
        />
        <p
          id={`${fieldId}-failure`}
          role="alert"
          className="text-small text-error [overflow-wrap:anywhere] empty:hidden"
        >
          {addFailure && <PathText text={addFailure} />}
        </p>
      </div>
      {windows ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <Button icon={<FolderOpen />} disabled={!live} onClick={() => void chooseWindowsFolder()}>
            Choose a Windows folder…
          </Button>
          <p className="min-w-0 flex-1 text-small text-muted">
            {!inWindows.folders.length && windowsDrivePath.test(field || location)
              ? "Agents and Git are much slower in a folder on a Windows drive than in one in Linux."
              : "The list below shows the folders in Linux."}
          </p>
        </div>
      ) : null}
      <div className="flex flex-col overflow-hidden rounded-card border border-line">
        <div className="flex items-center gap-1.5 border-b border-line bg-fill px-2.5 py-1.5">
          <span
            className="min-w-0 flex-1 truncate font-code text-code text-muted"
            title={plainText(location)}
          >
            {!worktree && <>{machine} · </>}
            <PathText text={location} />
          </span>
          <Button icon={<ArrowUp />} disabled={!live || up === null} onClick={goUp}>
            Up
          </Button>
          <Button icon={<House />} disabled={!live} onClick={goHome}>
            Home
          </Button>
          <Switch
            label="Show hidden"
            disabled={!live}
            checked={hidden}
            onCheckedChange={switchHidden}
            className="ml-1 text-small"
          />
        </div>
        <div className="relative h-72">
          <div
            ref={list}
            role="listbox"
            tabIndex={0}
            aria-disabled={!live || undefined}
            aria-label={`Folders in ${plainText(location)}${worktree ? "" : " on " + plainText(machine)}`}
            aria-activedescendant={selectedId}
            aria-busy={loading}
            onKeyDown={onListKey}
            className="h-full overflow-y-auto py-1 outline-none focus-visible:ring-2 focus-visible:ring-accent-border focus-visible:ring-inset"
          >
            {entries.map((entry, index) => (
              <div
                key={entry.name}
                id={optionId(index)}
                role="option"
                aria-label={rowName(entry)}
                aria-selected={pathOf(entry) === selected}
                aria-disabled={live && entry.readable ? undefined : true}
                onClick={() => {
                  list.current?.focus();
                  select(entry);
                }}
                onDoubleClick={() => openEntry(entry)}
                className={cx(
                  "mx-1 flex h-7 items-center gap-2 rounded-row px-2 text-ui select-none",
                  "[&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]",
                  entry.readable ? "cursor-default hover:bg-hover" : "cursor-default opacity-45",
                  pathOf(entry) === selected && "bg-chosen font-medium",
                )}
              >
                <Folder className="text-subtle" />
                <span className="min-w-0 truncate">
                  <PathText text={entry.name} />
                </span>
                {entry.link ? <Link2 aria-hidden className="text-subtle" /> : null}
                <span className="flex-1" />
                {entry.git ? <Badge>Git</Badge> : null}
                {entry.project !== undefined ? <Badge variant="accent">Added</Badge> : null}
                {entry.readable ? null : <span className="text-small text-muted">No access</span>}
              </div>
            ))}
          </div>
          {message !== null ? (
            <p
              className={cx(
                "pointer-events-none absolute inset-x-0 top-0 px-4 py-3 text-small [overflow-wrap:anywhere]",
                failure === null ? "text-muted" : "text-error",
              )}
            >
              <PathText text={message} />
            </p>
          ) : null}
          <p
            role="status"
            className="pointer-events-none absolute right-2 bottom-1.5 text-small text-subtle"
          >
            {showLoading ? "Loading…" : ""}
          </p>
        </div>
      </div>
      {failure === null && listing?.truncated ? (
        <p className="text-small text-muted">
          Not every folder here is shown. Type a path in the folder field to reach any folder.
        </p>
      ) : null}
      <GitFolderRows
        group={inWindows}
        title={inWindowsTitle}
        note={inWindowsNote}
        row={({ path, shown: written }, content) => (
          <button
            type="button"
            title={written}
            aria-pressed={field === path}
            disabled={!live || adding}
            className={gitFolderRowClass(field === path)}
            onClick={() => {
              setSelected(null);
              changeField(path);
            }}
          >
            {content}
          </button>
        )}
      />
    </>
  );
  return (
    <Dialog
      title={picker ? picker.title : worktree ? "Worktree folder" : `Look elsewhere on ${machine}`}
      size="large"
      description={picker?.description}
      open={open}
      onOpenChange={(next) => {
        if (!next && !adding) onClose();
      }}
      initialFocus={list}
      finalFocus={picker?.focus}
      footer={
        <>
          <DialogClose>
            <Button disabled={adding}>Cancel</Button>
          </DialogClose>
          {picker ? (
            <Button
              variant="primary"
              disabled={!live || loading || !listing || adding}
              onClick={() => {
                if (!pending.current && listing)
                  void pick(picker.useField && field ? field : listing.path);
              }}
            >
              Use this folder
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={!live || field === "" || adding || (!worktree && fieldIsProject)}
              onClick={() => void add()}
            >
              {worktree ? "Choose folder" : "Add folder"}
            </Button>
          )}
        </>
      }
    >
      {picker && !live && <p role="status">Disconnected. Folders may be out of date.</p>}
      {browser}
    </Dialog>
  );
}
