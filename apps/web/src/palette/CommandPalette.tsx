import { downloadAction } from "../update/current";
import { useAgentPickerAvailable } from "../agent-line/picker";
import { directorySummary, machinePlace } from "../connection/status";
import { Autocomplete } from "@base-ui/react/autocomplete";
import { useFileMatches } from "../files/finder";
import { openFile, viewerTarget } from "../files/context";
import { plainText, splitPath } from "../git/paths";
import { PathText } from "../git/PathText";
import { Search } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { captureStopTarget } from "../composer/StopDialog";
import {
  commandMatches,
  commands,
  runCommand,
  titleMatchesFirst,
  type Command,
} from "../commands/registry";
import { useMachinesStore } from "../machines/context";
import { filterCommands } from "../machines/filter";
import { useSeveralMachines } from "../machines/several";
import { composerOf, focusComposer } from "../composer/focus";
import { useSource, useSourceState, type SessionSource } from "../sessions/data";
import { openSession } from "../sessions/open";
import { newSessionTitle, TitleText } from "../sessions/SessionRow";
import { matchingSessions, type SessionMatch } from "../sessions/search";
import { closePalette, focusAfterClose, useOverlays } from "../shell/overlays";
import { Badge } from "../ui/Badge";
import { cx } from "../ui/classes";
import { DialogFrame } from "../ui/Dialog";
import { KeyHint } from "../ui/KeyHint";

type PaletteItem =
  | { kind: "file"; path: string }
  | { kind: "command"; command: Command }
  | ({ kind: "session" } & SessionMatch);

interface PaletteGroup {
  value: string;
  items: PaletteItem[];
}

function itemKey(item: PaletteItem) {
  if (item.kind === "file") return "file:" + item.path;
  return item.kind === "command" ? `command:${item.command.id}` : `session:${item.session.id}`;
}

function itemText(item: PaletteItem) {
  if (item.kind === "file") return item.path;
  return item.kind === "command" ? item.command.title : item.session.title || newSessionTitle;
}

function runFromPalette(command: Command) {
  if (runCommand(command) && command.id === "files.go") return;
  closePalette({ focus: command.focusAfter });
}

function Hint({ keys, children }: { keys: string; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      <KeyHint>{keys}</KeyHint>
      {children}
    </span>
  );
}

function ItemContent({ item }: { item: PaletteItem }) {
  const state = useSourceState();
  const several = useSeveralMachines();
  if (item.kind === "file") {
    const { name, folder } = splitPath(item.path);
    return (
      <>
        <span className="truncate">
          <PathText text={name} />
        </span>
        <span className="truncate text-muted">
          <PathText text={folder || "/"} />
        </span>
      </>
    );
  }
  if (item.kind === "command") {
    return (
      <>
        <span className="min-w-0 flex-1 truncate">{item.command.title}</span>
        {item.command.shortcut ? <KeyHint>{item.command.shortcut}</KeyHint> : null}
      </>
    );
  }
  const machine = state?.machines.find((m) => m.id === item.session.machine);
  const place =
    machine && (several || directorySummary(machine).tone !== "connected")
      ? machinePlace(machine)
      : null;
  return (
    <>
      {place && <span className="truncate text-muted">{place}</span>}
      <span className={cx("min-w-0 shrink truncate", !item.session.title && "text-muted")}>
        <TitleText title={item.session.title} />
      </span>
      <span className="max-w-[40%] shrink-0 truncate text-meta text-subtle">{item.project}</span>
      {item.badge ? <Badge>{item.badge}</Badge> : null}
      <span className="flex-1" />
    </>
  );
}

function useArchivedSearch(
  source: SessionSource,
  open: boolean,
  query: string,
  searchRevision?: number,
) {
  useEffect(() => {
    if (!open || !query.trim()) return;
    void source.searchArchived(query);
    if (source.forMachine)
      return () => {
        void source.searchArchived("");
      };
  }, [source, open, query, searchRevision]);
}

interface Highlight {
  query: string;
  key: string | null;
}

/**
  Base UI keeps the highlight at its index instead, and offers no way to set it: moving the
  pointer over an item is the one way it takes, so the item is given that event.
*/
function useKeptHighlight(list: React.RefObject<HTMLDivElement | null>, query: string) {
  const wanted = useRef<Highlight>({ query, key: null });
  const [, look] = useState<object>();
  useLayoutEffect(() => {
    const items = [...(list.current?.querySelectorAll<HTMLElement>("[data-key]") ?? [])];
    const item = items.find((element) => element.dataset.key === wanted.current.key);
    if (wanted.current.query !== query || !item) {
      const shown = items.find((element) => element.hasAttribute("data-highlighted"));
      wanted.current = { query, key: shown?.dataset.key ?? null };
    } else if (!item.hasAttribute("data-highlighted")) {
      item.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, movementX: 1 }));
    }
  });
  return (key: string | null, reason: string) => {
    if (reason !== "none" || wanted.current.query !== query) wanted.current = { query, key };
    // Base UI moved it on its own, after the palette's layout effect ran.
    else if (wanted.current.key !== key) look({});
  };
}

export function CommandPalette() {
  const { palette, fileMode } = useOverlays();
  const source = useSource();
  const state = useSourceState();
  const machines = useMachinesStore();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  useArchivedSearch(source, palette && !fileMode, query, state?.archived.searchRevision);
  const files = useFileMatches(palette, fileMode, query);
  useLayoutEffect(() => {
    if (palette && fileMode) input.current?.focus();
  }, [palette, fileMode]);
  const highlighted = useKeptHighlight(list, query);
  const [openedFor, setOpenedFor] = useState("");
  const mode = palette ? (fileMode ? "files" : "commands") : "";
  const [sameStopTarget, setStopTarget] = useState<() => boolean>();
  const [download, setDownload] = useState<() => void>();
  const [available, setAvailable] = useState<Set<Command>>(() => new Set());
  if (mode !== openedFor) {
    setOpenedFor(mode);
    if (palette) {
      setStopTarget(() => captureStopTarget());
      const action = downloadAction();
      setDownload(() => action);
      setAvailable(new Set(commands.filter((command) => command.available())));
      setQuery("");
    }
  }
  const groups: PaletteGroup[] = [];
  const sessions = !fileMode && query.trim() ? matchingSessions(state, query, Date.now()) : [];
  if (sessions.length > 0) {
    groups.push({
      value: "Sessions",
      items: sessions.map((match) => ({ kind: "session", ...match })),
    });
  }
  const canSwitch = useAgentPickerAvailable();
  const filters = filterCommands(state, machines).filter((command) =>
    commandMatches(command, query),
  );
  const known = commands.filter((command) => {
    if (palette && command.id === "session.moveToWorktree")
      return command.available() && commandMatches(command, query);
    const shown =
      palette && command.id === "session.switchAgent" ? canSwitch : available.has(command);
    return shown && commandMatches(command, query);
  });
  const matched = titleMatchesFirst([...known, ...filters], query);
  if (!fileMode && matched.length > 0) {
    groups.push({
      value: "Commands",
      items: matched.map((command) => ({ kind: "command", command })),
    });
  }
  if (files?.paths?.length)
    groups.push({
      value: "Files in this session's folder",
      items: files.paths.map((path) => ({ kind: "file", path })),
    });
  const choose = (item: PaletteItem) => {
    if (item.kind === "file") {
      openFile(item.path);
      closePalette({ focus: viewerTarget });
      return;
    }
    if (item.kind === "command") {
      const { command } = item;
      if (command.id === "session.stop" && !sameStopTarget?.()) {
        closePalette();
        return;
      }
      runFromPalette(
        command.id === "update.download" && download ? { ...command, run: download } : command,
      );
    } else {
      const id = item.session.id;
      openSession(source, item.session);
      focusComposer(id);
      closePalette({ focus: () => composerOf(id) });
    }
  };
  return (
    <DialogFrame
      open={palette}
      onOpenChange={(open) => {
        if (!open) closePalette();
      }}
      aria-label="Command palette"
      initialFocus={input}
      finalFocus={focusAfterClose}
      className="palette-layer overflow-hidden"
    >
      <Autocomplete.Root
        open
        inline
        items={groups}
        filter={null}
        value={query}
        onValueChange={setQuery}
        itemToStringValue={itemText}
        autoHighlight="always"
        keepHighlight
        onItemHighlighted={(item: PaletteItem | undefined, { reason }) =>
          highlighted(item ? itemKey(item) : null, reason)
        }
      >
        <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-line px-3.5">
          <Search aria-hidden className="size-4 shrink-0 text-muted" strokeWidth={1.75} />
          <Autocomplete.Input
            ref={input}
            aria-label={fileMode ? "Go to file" : "Search commands and sessions"}
            placeholder={fileMode ? "Go to file" : "Search"}
            className="h-full min-w-0 flex-1 bg-transparent text-ui text-primary outline-none placeholder:text-subtle"
          />
          <KeyHint>Esc</KeyHint>
        </div>
        <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
          {!fileMode && query.trim() && state?.filter !== undefined && (
            <>
              {!!state.archived.incomplete?.length && (
                <p className="px-2.5 text-muted">
                  Partial results. Incomplete on {state.archived.incomplete.join(", ")}.
                </p>
              )}
              {state.archived.searchFailure && (
                <p role="status" className="px-2.5 text-muted">
                  {state.archived.searchFailure}
                </p>
              )}
            </>
          )}
          {!files ? (
            <Autocomplete.Empty className="px-2.5 py-6 text-center text-muted empty:hidden">
              No matches
            </Autocomplete.Empty>
          ) : null}
          <Autocomplete.List aria-label={fileMode ? "Files" : undefined}>
            {(group: PaletteGroup) => (
              <Autocomplete.Group key={group.value} items={group.items}>
                <Autocomplete.GroupLabel className="px-2.5 pt-1.5 pb-1 text-micro text-subtle uppercase">
                  {group.value}
                </Autocomplete.GroupLabel>
                <Autocomplete.Collection>
                  {(item: PaletteItem) => (
                    <Autocomplete.Item
                      key={itemKey(item)}
                      data-key={itemKey(item)}
                      aria-label={item.kind === "file" ? plainText(item.path) : undefined}
                      value={item}
                      onClick={() => choose(item)}
                      className="flex h-8 cursor-default items-center gap-3 rounded-md px-2.5 text-ui outline-none select-none data-highlighted:bg-hover"
                    >
                      <ItemContent item={item} />
                    </Autocomplete.Item>
                  )}
                </Autocomplete.Collection>
              </Autocomplete.Group>
            )}
          </Autocomplete.List>
          {files ? (
            <div role="status" className="px-2.5 text-small text-muted">
              {files.message}
              {files.incomplete ? <p>Not every file was searched.</p> : null}
            </div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-4 border-t border-line bg-surface px-3.5 py-2 text-small text-muted">
          <Hint keys="↑↓">Navigate</Hint>
          <Hint keys="↵">Run</Hint>
          <Hint keys="Esc">Close</Hint>
        </div>
      </Autocomplete.Root>
    </DialogFrame>
  );
}
