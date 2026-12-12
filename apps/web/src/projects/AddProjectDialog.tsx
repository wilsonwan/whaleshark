import { ArrowUp, Folder, House, Link2 } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  useLayoutEffect,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import { CloneForm } from "./CloneForm";
import { Tabs } from "../ui/Tabs";
import { useSource } from "../sessions/data";
import { entryPath, type FolderEntry, type FolderListing } from "../sessions/project-actions";
import {
  closeAddProject,
  focusAfterClose,
  getOverlays,
  showAddedProject,
  useOverlays,
} from "../shell/overlays";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Dialog, DialogClose } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Switch } from "../ui/Switch";

/*
  The Add project dialog. Its folder browser lists the folders of the machine the server runs on,
  only through the data interface, so it works the same for any machine the source reaches.
*/

/** How long a listing is on its way before the list says it is loading. */
export const loadingDelayMs = 250;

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

/** What the user had in the field and the list when a listing was asked for. */
interface Snapshot {
  field: string;
  selected: string | null;
}

/** A listing on its way. */
interface Pending {
  path: string | undefined;
  fill: boolean;
  snapshot: Snapshot;
}

interface Shown {
  /** The folder the bar shows: the folder listed, or the path whose listing failed. */
  location: string;
  /** The listing whose rows show. It stays while the next one is on its way. */
  listing: FolderListing | null;
  /** The message of the listing that failed. */
  failure: string | null;
}

/** The dialog, opened by the overlays. Each opening starts afresh. */
export function AddProjectDialog() {
  const { addProject } = useOverlays();
  const open = addProject !== null;
  const [opening, setOpening] = useState(0);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setOpening(opening + 1);
  }
  return <FolderDialog key={opening} open={open} onClose={closeAddProject} />;
}

const noSubscription = () => () => {};

export function FolderDialog({
  open,
  onClose,
  worktree = false,
  picker,
}: {
  open: boolean;
  onClose: () => void;
  worktree?: boolean;
  picker?: {
    parent?: string;
    choose: (path?: string) => void;
    focus: RefObject<HTMLButtonElement | null>;
  };
}) {
  const source = useSource();
  const addProject = !picker && !worktree;
  const target = useSyncExternalStore(
    open && addProject ? source.subscribeClones : noSubscription,
    () => source.getClones().target,
  );
  const [owner] = useState({ source, target });
  const retry = addProject ? getOverlays().cloneReview : undefined;
  const abandoned =
    source !== owner.source || target !== owner.target || (retry && retry.source !== source);
  const review = abandoned ? undefined : retry?.input;
  const [tab, setTab] = useState<"existing" | "clone">(review ? "clone" : "existing");
  const [locked, setLocked] = useState(false);
  const [home, setHome] = useState<string | null>(null);
  const url = useRef<HTMLInputElement>(null);
  const listId = useId();
  const fieldId = useId();
  const list = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<Shown>({ location: "~", listing: null, failure: null });
  const [hidden, setHidden] = useState(false);
  const [loading, setLoading] = useState(false);
  const [showLoading, setShowLoading] = useState(false);
  /** The path of the row selected. */
  const [selected, setSelectedState] = useState<string | null>(null);
  const [field, setFieldState] = useState("");
  // The field and the selection as of the last change, for a reply that arrives later.
  const fieldNow = useRef("");
  const selectedNow = useRef<string | null>(null);
  /** The listing on its way, if any. */
  const pending = useRef<Pending | null>(null);
  const [adding, setAdding] = useState(false);
  const [addFailure, setAddFailure] = useState<string | null>(null);
  /** Counts listings asked for, so that a reply for a folder already left is ignored. */
  const generation = useRef(0);
  const mounted = useRef(true);

  useLayoutEffect(() => {
    if (abandoned && open && addProject) closeAddProject();
  }, [abandoned, open, addProject]);
  useLayoutEffect(() => {
    if (tab === "existing" && open) list.current?.focus();
  }, [tab, open]);
  useEffect(() => {
    if (!open || !addProject || adding || locked) return;
    function shortcut(event: globalThis.KeyboardEvent) {
      if (
        !event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.shiftKey ||
        (event.key !== "1" && event.key !== "2")
      )
        return;
      event.preventDefault();
      setTab(event.key === "1" ? "existing" : "clone");
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, [open, addProject, adding, locked]);

  useEffect(() => {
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
  };
  const setSelected = (path: string | null) => {
    selectedNow.current = path;
    setSelectedState(path);
  };

  /**
    Lists a folder, or the home folder when no path is given. With `fill`, the folder field
    takes the folder's real path once it lists. The reply fills the field and clears the
    selection only while both are still what they were when the listing was asked for, so it
    never undoes what the user did meanwhile.
  */
  async function browse(
    path: string | undefined,
    fill = false,
    showHidden = hidden,
    snapshot: Snapshot = { field: fieldNow.current, selected: selectedNow.current },
  ) {
    const asked = ++generation.current;
    pending.current = { path, fill, snapshot };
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
    pending.current = null;
    setLoading(false);
    const after = source.getConnection();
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
      setHome(outcome.value.home);
      setShown({ location: outcome.value.path, listing: outcome.value, failure: null });
      if (fill && untouched) changeField(outcome.value.path);
    } else {
      setShown({ location: path ?? "~", listing: null, failure: outcome.failure.message });
    }
  }

  useEffect(() => {
    if (open) void browse(picker?.parent);
  }, []);

  const { listing, failure, location } = shown;
  const entries = tab === "existing" && failure === null ? (listing?.entries ?? []) : [];
  const enabled = entries.filter((entry) => entry.readable);
  const up = failure !== null ? typedParent(location) : listing ? listing.parent : null;

  const pathOf = (entry: FolderEntry) => entryPath(listing!.path, entry.name);
  const optionId = (index: number) => `${listId}-option-${index}`;
  const selectedIndex = entries.findIndex((entry) => pathOf(entry) === selected);

  function select(entry: FolderEntry) {
    if (!entry.readable) return;
    setSelected(pathOf(entry));
    changeField(pathOf(entry));
    const index = entries.indexOf(entry);
    document.getElementById(optionId(index))?.scrollIntoView?.({ block: "nearest" });
  }

  function openEntry(entry: FolderEntry) {
    if (!entry.readable) return;
    select(entry);
    void browse(pathOf(entry), true);
  }

  const goUp = () => {
    if (up !== null) void browse(up);
  };
  const goHome = () => void browse(undefined);

  /** Lists again with hidden folders, or without: the folder on its way, or else the one shown. */
  function switchHidden(next: boolean) {
    setHidden(next);
    const going = pending.current;
    if (going) void browse(going.path, going.fill, next, going.snapshot);
    else void browse(failure === null && listing ? listing.path : location, false, next);
  }

  function onListKey(event: KeyboardEvent<HTMLDivElement>) {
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
      case "Enter": {
        event.preventDefault();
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

  /** Whether the field holds the path of a folder the browser shows as already a project. */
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
    if (
      !mounted.current ||
      owner.target !== source.getClones().target ||
      getOverlays().addProject === null
    )
      return;
    setAdding(false);
    if (outcome.ok) showAddedProject(outcome.value.id);
    else setAddFailure(outcome.failure.message);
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
          onChange={(event) => changeField(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            if (field !== "") void browse(field, true);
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
      <div className="flex flex-col overflow-hidden rounded-lg border border-line">
        <div className="flex items-center gap-1.5 border-b border-line bg-surface px-2.5 py-1.5">
          <span
            className="min-w-0 flex-1 truncate font-code text-code text-muted"
            title={plainText(location)}
          >
            <PathText text={location} />
          </span>
          <Button icon={<ArrowUp />} disabled={up === null} onClick={goUp}>
            Up
          </Button>
          <Button icon={<House />} onClick={goHome}>
            Home
          </Button>
          <Switch
            label="Show hidden"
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
            aria-label={`Folders in ${plainText(location)}`}
            aria-activedescendant={selectedIndex === -1 ? undefined : optionId(selectedIndex)}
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
                aria-disabled={entry.readable ? undefined : true}
                onClick={() => {
                  list.current?.focus();
                  select(entry);
                }}
                onDoubleClick={() => openEntry(entry)}
                className={cx(
                  "mx-1 flex h-7 items-center gap-2 rounded-md px-2 text-ui select-none",
                  "[&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]",
                  entry.readable
                    ? "cursor-default hover:bg-hover"
                    : "cursor-not-allowed opacity-45",
                  pathOf(entry) === selected && "bg-active font-medium",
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
    </>
  );
  return (
    <Dialog
      title={picker ? "Choose where to clone" : worktree ? "Worktree folder" : "Add project"}
      size="large"
      open={open}
      onOpenChange={(next) => {
        if (!next && !adding) onClose();
      }}
      initialFocus={tab === "clone" ? url : list}
      finalFocus={picker ? picker.focus : worktree ? undefined : focusAfterClose}
      footer={
        tab === "clone" ? null : (
          <>
            <DialogClose>
              <Button disabled={adding}>Cancel</Button>
            </DialogClose>
            {picker ? (
              <Button
                variant="primary"
                disabled={loading || !listing}
                onClick={() => {
                  if (!pending.current && listing) picker.choose(listing.path);
                }}
              >
                Use this folder
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={field === "" || adding || (!worktree && fieldIsProject)}
                onClick={() => void add()}
              >
                {worktree ? "Choose folder" : "Add project"}
              </Button>
            )}
          </>
        )
      }
    >
      {addProject && (
        <Tabs
          aria-label="Add project"
          value={tab}
          onValueChange={setTab}
          tabs={[
            { value: "existing", label: "Existing folder", disabled: locked },
            { value: "clone", label: "Clone by URL", disabled: adding },
          ]}
        />
      )}
      {addProject && open && (
        <CloneForm
          active={tab === "clone"}
          review={review}
          home={home}
          homeFailure={failure}
          field={url}
          lock={setLocked}
          existing={() => {
            changeField("");
            setSelected(null);
            setTab("existing");
            void browse(undefined);
          }}
          browser={(parent, choose, focus) => (
            <FolderDialog open picker={{ parent, choose, focus }} onClose={() => choose()} />
          )}
        />
      )}
      {tab === "existing" && browser}
    </Dialog>
  );
}
