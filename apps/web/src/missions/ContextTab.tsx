import type { MissionLibraryEntry } from "@whaleshark/protocol";
import {
  ClipboardCopy,
  Download,
  Info,
  Link,
  Pin,
  PinOff,
  SquareArrowOutUpRight,
  Trash2,
} from "lucide-react";
import {
  useDeferredValue,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { forwarding, sinceText, useMinuteClock, useSource, type MissionDetail } from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { AnchoredMenu, MenuItem, MenuSeparator } from "../ui/Menu";
import { openById } from "./act";
import { AddingLine, ReplaceQuestion } from "./AddingLine";
import { fromDialog } from "./chosen-files";
import { FileDetails } from "./FileDetails";
import { FileLook } from "./FileLook";
import {
  draggedFile,
  fileRow,
  FileRow,
  type FileHandlers,
  type FileNote,
  type MenuFrom,
} from "./FileRow";
import {
  AddMenu,
  FileSearch,
  FilesHeader,
  FilesViewMenu,
  FolderPath,
  ListHead,
} from "./FilesHeader";
import { useFileSort, useOpenFolder } from "./files-view";
import { useAdder, type Choice } from "./library-add";
import { copiesAs, copyFile, download } from "./library-read";
import { useLibrary, withEntry, withoutEntry } from "./library-store";
import { isBelow, libraryView, type LibraryRow, type ShownKind } from "./library-view";
import { makerOf } from "./library-words";
import { NewFolder } from "./NewFolder";
import { ProjectLayer } from "./ProjectLayer";
import { RemovedFiles } from "./RemovedFiles";
import { RoomLine } from "./RoomLine";
import { RulesCard } from "./RulesCard";
import { UndoRemoval } from "./UndoRemoval";
import { pinsDropped, useFileDrop } from "./use-file-drop";
import { useProject, type ShownMission, type useSessionsOf } from "./use";

interface KeyedRow extends LibraryRow {
  key: string;
}

/** What gets the focus once it is drawn: the row of an entry, or the first row. */
type Wanted = { entry: string } | "first";

const nothing: readonly MissionLibraryEntry[] = [];
const wordsOf = (problem: unknown) =>
  problem instanceof Error ? problem.message : "That did not work.";

/** What every thread of a project can use: the beginning of the rules, and its files. */
export function ContextTab({
  project,
  shown: { store, row, offline },
  detail,
  sessions,
  disabled,
  openRules,
}: {
  /** The key under which the choices for the project are kept. */
  project: string;
  shown: ShownMission;
  detail: MissionDetail;
  sessions: ReturnType<typeof useSessionsOf>;
  disabled: boolean;
  openRules: () => void;
}) {
  const { id } = row;
  const source = useSource();
  const now = useMinuteClock();
  const { list, failure, library } = useLibrary(store, id);
  const { adder, ...adding } = useAdder(store, id);
  const { folder: asked, openFolder } = useOpenFolder(project);
  const { sort, sortBy } = useFileSort();
  const [query, setQuery] = useState("");
  const [isSearchOpen, setSearchOpen] = useState(false);
  const [kind, setKind] = useState<ShownKind>("all");
  const [isOnRemoved, showRemoved] = useState(false);
  const [isNaming, setNaming] = useState(false);
  const [notes, setNotes] = useState<Readonly<Record<string, FileNote>>>({});
  const [menu, setMenu] = useState<{ key: string } & MenuFrom>();
  const [look, setLook] = useState<{
    entry: MissionLibraryEntry;
    opener: () => HTMLElement | null;
  }>();
  const [details, setDetails] = useState<{ entry: MissionLibraryEntry; key: string }>();
  const [removal, setRemoval] = useState<{
    row: LibraryRow;
    gone: readonly MissionLibraryEntry[];
  }>();
  const [isChangingFolders, changeFolders] = useState(false);

  const entries = list?.entries ?? nothing;
  if (removal && entries.some(({ id }) => id === removal.row.entry.id)) setRemoval(undefined);
  const search = useDeferredValue(query);
  const view = useMemo(
    () => libraryView(entries, { folder: asked, search, kind, sort }),
    [entries, asked, search, kind, sort],
  );
  const { folder, isFlat } = view;
  const pinned = view.pinned.map((each): KeyedRow => ({ ...each, key: `pinned-${each.entry.id}` }));
  const listed = view.rows.map((each): KeyedRow => ({ ...each, key: each.entry.id }));
  const rows = isOnRemoved ? [] : [...pinned, ...listed];
  const isAtTop = folder === "" && !isFlat;

  const root = useRef<HTMLDivElement>(null);
  const plus = useRef<HTMLButtonElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const folders = useRef<HTMLInputElement>(null);
  const rowElement = (key: string | undefined) =>
    key === undefined
      ? null
      : (root.current?.querySelector<HTMLElement>(`[${fileRow}="${CSS.escape(key)}"]`) ?? null);
  const wayBack = () => plus.current ?? root.current?.querySelector("button") ?? null;

  const [current, setCurrent] = useState<string>();
  const keys = rows.map(({ key }) => key);
  const tabStop = current !== undefined && keys.includes(current) ? current : keys[0];
  const focused = useRef<string>(undefined);
  const before = useRef<readonly string[]>([]);
  /** The row that stands where another was, by the key of the one that went. */
  const successor = useRef(new Map<string, string | undefined>());
  /** The row whose menu was opened, until the list has the focus again. */
  const menuOf = useRef<string>(undefined);
  /** Whether what the menu opened takes the focus itself. */
  const isElsewhere = useRef(false);
  const wanted = useRef<Wanted>(undefined);
  const nearestTo = (key: string) =>
    rowElement(key) ?? rowElement(successor.current.get(key)) ?? wayBack();

  useLayoutEffect(() => {
    const was = before.current;
    before.current = keys;
    const goal = wanted.current;
    const active = document.activeElement;
    const isFree = active === document.body || !!root.current?.contains(active);
    if (goal === "first") {
      wanted.current = undefined;
      focused.current = undefined;
      if (isFree) (rowElement(keys[0]) ?? wayBack())?.focus();
      return;
    }
    if (goal && entries.some((entry) => entry.id === goal.entry)) {
      wanted.current = undefined;
      const found = rowElement(goal.entry) ?? rowElement(`pinned-${goal.entry}`) ?? wayBack();
      if (isFree) found?.focus();
      return;
    }
    const left = focused.current ?? menuOf.current;
    if (left === undefined || !was.includes(left) || keys.includes(left)) return;
    const at = was.indexOf(left);
    const others = [...was.slice(at + 1), ...was.slice(0, Math.max(0, at)).reverse()];
    successor.current.set(
      left,
      others.find((key) => keys.includes(key)),
    );
    focused.current = undefined;
    if (active === document.body) nearestTo(left)?.focus();
  });

  const goTo = (path: string) => {
    const from = folder;
    const child = isBelow(from, path) ? from.slice(path ? path.length + 1 : 0).split("/")[0] : "";
    const childPath = path && child ? `${path}/${child}` : child;
    const entry = childPath && entries.find((one) => one.path === childPath);
    wanted.current = entry ? { entry: entry.id } : "first";
    setQuery("");
    setSearchOpen(false);
    setKind("all");
    setNaming(false);
    showRemoved(false);
    openFolder(path);
  };

  const rowAt = (key: string | undefined) => rows.find((each) => each.key === key);
  const note = (entry: string, next: FileNote | undefined) =>
    setNotes(({ [entry]: _, ...others }) => (next ? { ...others, [entry]: next } : others));
  const busy = useRef(new Set<string>());
  /** Does something with a file. What goes wrong stands at its row. */
  const run = async (entry: string, work: () => Promise<unknown>, words = "") => {
    if (busy.current.has(entry)) return;
    busy.current.add(entry);
    note(entry, words ? { text: words, isProblem: false } : undefined);
    try {
      await work();
      note(entry, undefined);
    } catch (problem) {
      note(entry, { text: wordsOf(problem), isProblem: true });
    } finally {
      busy.current.delete(entry);
    }
  };
  const pin = (entry: MissionLibraryEntry, isPinned: boolean) =>
    run(entry.id, async () => {
      const answer = await store.call("missions.libraryPin", {
        id,
        entry: entry.id,
        pinned: isPinned,
      });
      library.apply(withEntry(answer.entry));
    });
  const remove = (gone: LibraryRow) =>
    run(gone.entry.id, async () => {
      const { entry } = gone;
      await store.call("missions.libraryRemove", { id, entry: entry.id, removed: true });
      const inside =
        entry.kind === "folder" ? entries.filter(({ path }) => isBelow(path, entry.path)) : [];
      library.apply(withoutEntry(entry));
      setRemoval({ row: gone, gone: inside });
    });
  const undo = async ({ row: { entry }, gone }: NonNullable<typeof removal>) => {
    try {
      const answer = await store.call("missions.libraryRemove", {
        id,
        entry: entry.id,
        removed: false,
      });
      wanted.current = { entry: entry.id };
      library.apply(...[...gone, answer.entry].map(withEntry));
      setRemoval(undefined);
      return "";
    } catch (problem) {
      return wordsOf(problem);
    }
  };
  const makeFolder = async (path: string) => {
    try {
      const { entry } = await store.call("missions.libraryFolder", { id, path });
      const active = document.activeElement;
      if (active === document.body || active?.matches("input"))
        wanted.current = { entry: entry.id };
      setNaming(false);
      library.apply(withEntry(entry));
      return "";
    } catch (problem) {
      return wordsOf(problem);
    }
  };
  const open = ({ key, entry }: KeyedRow) => {
    if (entry.kind === "folder") goTo(entry.path);
    else if (!offline) setLook({ entry, opener: () => nearestTo(key) });
  };

  const latest = useRef<FileHandlers>(null);
  useLayoutEffect(() => {
    latest.current = {
      open: (key) => {
        const pressed = rowAt(key);
        if (pressed) open(pressed);
      },
      menu: (key, from) => {
        menuOf.current = key;
        isElsewhere.current = false;
        setMenu({ key, ...from });
      },
      remove: (key) => {
        const pressed = rowAt(key);
        if (pressed && !disabled) void remove(pressed);
      },
    };
  });
  const [handlers] = useState(() => forwarding(latest));

  const add = (chosen: Choice["chosen"], at: string, pins = false) =>
    adder.add({ source, folder: at, chosen, pins });
  const over = useFileDrop(root, !disabled && !isOnRemoved, (chosen, pins) =>
    add(chosen, pins ? "" : folder, pins),
  );
  const input = (isFolder: boolean) => (
    <input
      ref={isFolder ? folders : files}
      type="file"
      hidden
      multiple
      aria-label={isFolder ? "A folder to add" : "Files to add"}
      {...(isFolder && { webkitdirectory: "" })}
      onChange={({ currentTarget }) => {
        const chosen = fromDialog(currentTarget.files ?? []);
        currentTarget.value = "";
        if (chosen.files.length || chosen.leftOut) add(() => chosen, folder);
      }}
    />
  );

  const coordinator = detail.mission.session;
  const rowProps = ({ key, entry, files: count }: KeyedRow, isPinnedRow: boolean) => ({
    id: key,
    source,
    mission: id,
    entry,
    files: count,
    age: sinceText(entry.createdAt, now),
    maker: makerOf(entry, coordinator),
    hasFolder: isFlat || isPinnedRow,
    note: notes[entry.id],
    isTabStop: key === tabStop,
    hasOpenMenu: menu?.key === key,
    isOffline: offline,
    isDraggable: !disabled && isAtTop && !entry.pinned,
    handlers,
  });

  function onFocus({ target }: FocusEvent) {
    if (root.current?.contains(target)) menuOf.current = undefined;
    focused.current = target.getAttribute(fileRow) ?? undefined;
    if (focused.current !== undefined) setCurrent(focused.current);
  }
  function onBlur({ target }: FocusEvent) {
    // While another window takes the focus, the row stays the active element of this one.
    if (document.activeElement !== target) focused.current = undefined;
  }
  function onKeyDown(event: KeyboardEvent) {
    const key = event.target instanceof Element ? event.target.getAttribute(fileRow) : null;
    if (key === null || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const at = keys.indexOf(key);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: keys.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    rowElement(keys[next])?.focus();
  }

  const endNaming = () => {
    const isInField = document.activeElement?.matches("input");
    setNaming(false);
    if (isInField) plus.current?.focus();
  };

  const isEmpty = !entries.some((entry) => entry.kind === "folder" || entry.kind === "file");
  const card = isAtTop && <RulesCard rules={detail.mission.rules} onOpen={openRules} />;
  const content = !list ? null : isOnRemoved ? (
    <RemovedFiles
      source={source}
      store={store}
      mission={id}
      library={library}
      disabled={disabled}
      offline={offline}
      now={now}
      onOpen={(entry, opener) => setLook({ entry, opener })}
      fallback={wayBack}
    />
  ) : (
    <>
      {card}
      {isAtTop && !isEmpty && (pinned.length > 0 || !disabled) && (
        <PinnedFiles
          isEmpty={!pinned.length}
          onPin={
            disabled
              ? undefined
              : (dragged) => {
                  const entry = entries.find((each) => each.id === dragged);
                  if (entry && !entry.pinned) void pin(entry, true);
                }
          }
        >
          {pinned.map((each) => (
            <FileRow key={each.key} {...rowProps(each, true)} />
          ))}
        </PinnedFiles>
      )}
      {!isEmpty && (
        <section aria-label="Files" className="flex min-w-0 flex-col">
          <ListHead sort={sort} sortBy={sortBy} />
          {isNaming && <NewFolder folder={folder} make={makeFolder} onEnd={endNaming} />}
          <ul className="flex min-w-0 flex-col">
            {listed.map((each) => (
              <FileRow key={each.key} {...rowProps(each, false)} />
            ))}
          </ul>
          {!listed.length && !isNaming && (
            <p role="status" className="py-1.5 text-small text-muted">
              {isFlat ? "No file fits." : "This folder is empty."}
            </p>
          )}
        </section>
      )}
      {isEmpty && isNaming && <NewFolder folder="" make={makeFolder} onEnd={endNaming} />}
      {isEmpty && <NoFiles onAdd={disabled ? undefined : () => files.current?.click()} />}
    </>
  );
  const pressed = rowAt(menu?.key);
  return (
    <div
      ref={root}
      className="flex min-w-0 grow flex-col gap-3"
      onFocus={onFocus}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
    >
      {list && (
        <FilesHeader
          path={
            <FolderPath
              folder={isOnRemoved ? "" : folder}
              {...(isOnRemoved && { last: "Removed" })}
              className={isSearchOpen && !isOnRemoved ? "hidden! @lg:flex!" : ""}
              onOpen={goTo}
            />
          }
        >
          {!isOnRemoved && (
            <>
              {!disabled && (
                <AddMenu
                  ref={plus}
                  onFiles={() => files.current?.click()}
                  onFolder={() => folders.current?.click()}
                  onNewFolder={() => setNaming(true)}
                  onFoldersOfProject={() => changeFolders(true)}
                />
              )}
              <FileSearch
                text={query}
                onChange={setQuery}
                isOpen={isSearchOpen}
                setOpen={setSearchOpen}
              />
              <FilesViewMenu
                counts={view.counts}
                kind={kind}
                setKind={setKind}
                sort={sort}
                sortBy={sortBy}
                onRemoved={() => {
                  wanted.current = "first";
                  setQuery("");
                  setSearchOpen(false);
                  setKind("all");
                  setNaming(false);
                  showRemoved(true);
                }}
              />
            </>
          )}
        </FilesHeader>
      )}
      {offline && (
        <p role="status" className="text-small text-muted">
          Disconnected.
        </p>
      )}
      <AddingLine state={adding} adder={adder} isOffline={offline} />
      {failure && (
        <div role="alert" className="flex flex-col items-start gap-2 text-small">
          {failure}
          <Button size="small" onClick={library.retry}>
            Try again
          </Button>
        </div>
      )}
      {!list && !failure && !offline && <p className="text-small text-muted">Loading…</p>}
      {content}
      {list && (
        <div className="sticky bottom-0 z-10 -mx-4 mt-auto -mb-5 flex flex-col">
          {removal && (
            <div className="pointer-events-none flex flex-col px-4 pb-2 *:pointer-events-auto">
              <UndoRemoval
                key={removal.row.entry.id}
                entry={removal.row.entry}
                files={removal.row.files}
                undo={() => undo(removal)}
                onEnd={() => setRemoval(undefined)}
              />
            </div>
          )}
          <div className="border-t border-line bg-sheet px-4 py-1.5">
            <RoomLine list={list} />
          </div>
        </div>
      )}
      {input(false)}
      {input(true)}
      {over &&
        createPortal(
          <div className="pointer-events-none absolute inset-0 z-20 flex items-end justify-center rounded-card border-2 border-accent p-6">
            <p className="floating-layer max-w-full rounded-card px-3.5 py-2 text-ui wrap-anywhere">
              {folder ? `Add to “${folder}”` : "Add to the files of the project"}
            </p>
          </div>,
          over,
        )}
      <AnchoredMenu
        open={!!pressed}
        onClose={() => setMenu(undefined)}
        anchor={menu ? anchorOf(menu, rowElement(menu.key)) : null}
        finalFocus={() => !isElsewhere.current && (nearestTo(menuOf.current ?? "") ?? true)}
      >
        {pressed && (
          <FileItems
            entry={pressed.entry}
            isArchived={disabled && !offline}
            isOffline={offline}
            open={() => {
              isElsewhere.current = pressed.entry.kind !== "folder";
              open(pressed);
            }}
            save={() =>
              void run(
                pressed.entry.id,
                () => download({ source, mission: id, entry: pressed.entry }),
                "Downloading…",
              )
            }
            copy={() =>
              void run(
                pressed.entry.id,
                () => copyFile({ source, mission: id, entry: pressed.entry }),
                "Copying…",
              )
            }
            copyPath={() =>
              void run(pressed.entry.id, () => navigator.clipboard.writeText(pressed.entry.path))
            }
            pin={() => void pin(pressed.entry, !pressed.entry.pinned)}
            showDetails={() => {
              isElsewhere.current = true;
              setDetails({ entry: pressed.entry, key: pressed.key });
            }}
            remove={() => void remove(pressed)}
          />
        )}
      </AnchoredMenu>
      {look && (
        <FileLook
          key={look.entry.id}
          source={source}
          mission={id}
          entry={look.entry}
          entries={list?.entries}
          onOpenNew={(entry) => setLook({ ...look, entry })}
          opener={look.opener}
          onClose={() => setLook(undefined)}
        />
      )}
      {details && (
        <FileDetails
          entry={details.entry}
          entries={entries}
          maker={makerOf(details.entry, coordinator)}
          onOpenThread={threadOf(details.entry)}
          opener={() => nearestTo(details.key)}
          onClose={() => setDetails(undefined)}
        />
      )}
      {adding.step.kind === "asking" && (
        <ReplaceQuestion
          taken={adding.step.taken}
          hasOthers={adding.step.hasOthers}
          opener={wayBack}
          onAnswer={adder.answer}
        />
      )}
      {isChangingFolders && (
        <FoldersOfProject
          machine={sessions.machine}
          id={id}
          opener={wayBack}
          onClose={() => changeFolders(false)}
        />
      )}
    </div>
  );

  function threadOf({ thread }: MissionLibraryEntry) {
    const session = detail.parts.find((part) => part.id === thread?.id)?.session;
    return session ? () => openById(source, sessions.whole(session)) : undefined;
  }
}

function anchorOf({ point, isAtDots }: MenuFrom, row: HTMLElement | null) {
  if (point) {
    const { x, y } = point;
    return { getBoundingClientRect: () => DOMRect.fromRect({ x, y }) };
  }
  return isAtDots ? (row?.parentElement?.querySelector("[data-dots]") ?? row) : row;
}

/** The pinned files on top, or where one can be dropped to pin it. */
function PinnedFiles({
  isEmpty,
  onPin,
  children,
}: {
  isEmpty: boolean;
  /** Undefined while nothing can be pinned. */
  onPin: ((entry: string) => void) | undefined;
  children: ReactNode;
}) {
  const [isOver, setOver] = useState(false);
  return (
    <section
      aria-label="Pinned"
      {...{ [pinsDropped]: "" }}
      className={cx(
        "flex min-w-0 flex-col rounded-card",
        isEmpty && "items-center border border-dashed border-line-strong px-3.5 py-3 text-small",
        isOver && "bg-accent-soft",
      )}
      onDragOver={(event) => {
        if (!onPin || !event.dataTransfer.types.includes(draggedFile)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "link";
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        setOver(false);
        const entry = event.dataTransfer.getData(draggedFile);
        if (!entry) return;
        event.preventDefault();
        onPin?.(entry);
      }}
    >
      {isEmpty ? (
        <p className="text-center text-muted">A file dropped here stays on top</p>
      ) : (
        <>
          <h3 className="flex h-7 items-center text-small text-muted">Pinned</h3>
          <ul className="flex min-w-0 flex-col">{children}</ul>
        </>
      )}
    </section>
  );
}

function NoFiles({ onAdd }: { onAdd: (() => void) | undefined }) {
  return (
    <div className="flex grow flex-col items-center justify-center gap-3 py-8 text-center">
      <div className="flex max-w-80 flex-col gap-1">
        <p className="text-ui font-medium">No files yet</p>
        <p className="text-small text-muted">
          Every thread can read the files that you add here. Threads put here what they make for the
          others.
        </p>
      </div>
      {onAdd && <Button onClick={onAdd}>Add files</Button>}
    </div>
  );
}

function FileItems({
  entry,
  isArchived,
  isOffline,
  open,
  save,
  copy,
  copyPath,
  pin,
  showDetails,
  remove,
}: {
  entry: MissionLibraryEntry;
  /** Whether nothing that changes something is offered. */
  isArchived: boolean;
  isOffline: boolean;
  open: () => void;
  save: () => void;
  copy: () => void;
  copyPath: () => void;
  pin: () => void;
  showDetails: () => void;
  remove: () => void;
}) {
  const isFolder = entry.kind === "folder";
  const copies = copiesAs(entry);
  return (
    <>
      <MenuItem
        icon={<SquareArrowOutUpRight />}
        letter="O"
        disabled={isOffline && !isFolder}
        onClick={open}
      >
        Open
      </MenuItem>
      {!isFolder && (
        <MenuItem icon={<Download />} letter="D" disabled={isOffline} onClick={save}>
          Download
        </MenuItem>
      )}
      {copies && (
        <MenuItem icon={<ClipboardCopy />} letter="C" disabled={isOffline} onClick={copy}>
          Copy the {copies}
        </MenuItem>
      )}
      <MenuItem icon={<Link />} onClick={copyPath}>
        Copy the path
      </MenuItem>
      {!isArchived && (
        <MenuItem
          icon={entry.pinned ? <PinOff /> : <Pin />}
          letter="P"
          disabled={isOffline}
          onClick={pin}
        >
          {entry.pinned ? "Unpin" : "Pin"}
        </MenuItem>
      )}
      <MenuItem icon={<Info />} letter="I" onClick={showDetails}>
        Details
      </MenuItem>
      {!isArchived && (
        <>
          <MenuSeparator />
          <MenuItem icon={<Trash2 />} disabled={isOffline} onClick={remove}>
            Remove
          </MenuItem>
        </>
      )}
    </>
  );
}

function FoldersOfProject({
  machine,
  id,
  opener,
  onClose,
}: {
  machine: string;
  id: string;
  opener: () => HTMLElement | null;
  onClose: () => void;
}) {
  const project = useProject(machine, id);
  if (!project) return null;
  return (
    <ProjectLayer
      kind="change"
      project={project}
      anchor={opener}
      opener={opener}
      onArchive={() => {}}
      onClose={onClose}
    />
  );
}
