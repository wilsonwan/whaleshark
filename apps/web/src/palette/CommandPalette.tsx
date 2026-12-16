import { downloadAction } from "../update/current";
import { useAgentPickerAvailable } from "../agent-line/picker";
import { directorySummary, machineDescription } from "../connection/status";
import { AgentMark } from "../agent-line/AgentMark";
import { Autocomplete } from "@base-ui/react/autocomplete";
import { useFileMatches } from "../files/finder";
import { openFile, viewerTarget } from "../files/context";
import { plainText, splitPath } from "../git/paths";
import { PathText } from "../git/PathText";
import { ArrowLeft, Check, ChevronDown, ChevronRight, FileText, Search } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { captureStopTarget } from "../composer/StopDialog";
import {
  commandMatches,
  commands,
  holdsWords,
  runCommand,
  titleMatchesFirst,
  type Command,
} from "../commands/registry";
import { useMachinesStore } from "../machines/context";
import { filterCommands } from "../machines/filter";
import { useSeveralMachines } from "../machines/several";
import { composerOf, focusComposer } from "../composer/focus";
import {
  useSource,
  useSourceState,
  type SessionSource,
  projectName,
  type SourceState,
} from "../sessions/data";
import { openedSession } from "../sessions/current";
import { agoText } from "../sessions/time";
import { openSession } from "../sessions/open";
import { newSessionTitle, TitleText } from "../sessions/SessionRow";
import { matchingSessions, type SessionMatch } from "../sessions/search";
import { closePalette, focusAfterClose, useOverlays } from "../shell/overlays";
import { Badge } from "../ui/Badge";
import { cx } from "../ui/classes";
import { DialogFrame } from "../ui/Dialog";
import { KeyHint } from "../ui/KeyHint";
import { useAutomationNames } from "./automations";
import { limitGroups, sessionGroup } from "./groups";
import { canActOnOpenSession } from "../sessions/open-actions";
import { findSettings } from "../settings/search";
import { commandIcon } from "./icons";
import { byUse, noteCommand, openedSessions, recentSessions } from "./recent";
import {
  appearanceChoices,
  snoozeChoiceList,
  automationChoice,
  connectionChoices,
  projectChoice,
  projectGroups,
  settingChoice,
  stepCommand,
  stepOf,
  stepTitles,
  type Choice,
  type Step,
} from "./steps";

type PaletteItem =
  | { kind: "file"; path: string }
  | { kind: "command"; command: Command }
  | ({ kind: "session"; at?: number } & SessionMatch)
  | { kind: "choice"; choice: Choice }
  | { kind: "more"; group: string; count: number };

interface PaletteGroup {
  value: string;
  items: PaletteItem[];
}

function itemKey(item: PaletteItem) {
  switch (item.kind) {
    case "file":
      return "file:" + item.path;
    case "command":
      return "command:" + item.command.id;
    case "session":
      return "session:" + item.session.id;
    case "choice":
      return item.choice.key;
    case "more":
      return "more:" + item.group;
  }
}

function itemText(item: PaletteItem) {
  switch (item.kind) {
    case "file":
      return item.path;
    case "command":
      return item.command.title;
    case "session":
      return item.session.title || newSessionTitle;
    case "choice":
      return item.choice.title;
    case "more":
      return `Show all ${item.count}`;
  }
}

function Hint({ keys, children }: { keys: string; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      <KeyHint>{keys}</KeyHint>
      {children}
    </span>
  );
}

const iconClass = "size-4 shrink-0 text-muted";

function Detail({ children }: { children: ReactNode }) {
  return <span className="max-w-[45%] shrink-0 truncate text-meta text-subtle">{children}</span>;
}

function ItemContent({ item, several }: { item: PaletteItem; several: boolean }) {
  const state = useSourceState();
  if (item.kind === "file") {
    const { name, folder } = splitPath(item.path);
    return (
      <>
        <FileText aria-hidden className={iconClass} strokeWidth={1.75} />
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
    const step = stepOf(item.command);
    return (
      <>
        {commandIcon(item.command.id, iconClass)}
        <span className="min-w-0 flex-1 truncate">{item.command.title}</span>
        {item.command.shortcut ? <KeyHint>{item.command.shortcut}</KeyHint> : null}
        {step ? <ChevronRight aria-hidden className={iconClass} strokeWidth={1.75} /> : null}
      </>
    );
  }
  if (item.kind === "choice") {
    const { choice } = item;
    return (
      <>
        {choice.icon}
        <span className="min-w-0 flex-1 truncate">{choice.title}</span>
        {choice.detail ? <Detail>{choice.detail}</Detail> : null}
        {choice.current ? <Check aria-hidden className={iconClass} strokeWidth={1.75} /> : null}
      </>
    );
  }
  if (item.kind === "more") {
    return (
      <>
        <ChevronDown aria-hidden className={iconClass} strokeWidth={1.75} />
        <span className="min-w-0 flex-1 truncate text-muted">Show all {item.count}</span>
      </>
    );
  }
  const known = state?.machines.find((m) => m.id === item.session.machine);
  const summary = known && directorySummary(known);
  const machine = known && (several || summary?.tone !== "connected") ? known : undefined;
  const place =
    machine && summary?.tone !== "connected" ? machine.name + ", " + summary?.text : machine?.name;
  const ago = item.at === undefined ? null : agoText(item.at, Date.now());
  return (
    <>
      <AgentMark agent={item.session.agent} />
      <span className={cx("min-w-0 flex-1 truncate", !item.session.title && "text-muted")}>
        <TitleText title={item.session.title} />
      </span>
      {item.badge ? <Badge>{item.badge}</Badge> : null}
      <Detail>
        {[item.project, place, ago].filter(Boolean).join(" · ")}
        {machine ? <span className="sr-only">, {machineDescription(machine)}</span> : null}
      </Detail>
    </>
  );
}

function runFromPalette(command: Command) {
  if (runCommand(command) && command.id === "files.go") return;
  closePalette({ focus: command.focusAfter });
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

function sessionItems(matches: readonly SessionMatch[]): PaletteItem[] {
  return matches.map((match) => ({ kind: "session", ...match }));
}

function choiceItems(choices: readonly Choice[]): PaletteItem[] {
  return choices.map((choice) => ({ kind: "choice", choice }));
}

function choiceMatches(choice: Choice, query: string) {
  return holdsWords(choice.title, query);
}

function unreachable(state: SourceState | undefined) {
  if (!state || state.machines.length < 2) return [];
  return state.machines
    .filter((machine) => directorySummary(machine).tone !== "connected")
    .map((machine) => machine.name);
}

export function CommandPalette() {
  const { palette, fileMode } = useOverlays();
  const source = useSource();
  const state = useSourceState();
  const machines = useMachinesStore();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [step, setStep] = useState<Step | null>(null);
  const [expanded, setExpanded] = useState<{ key: string; groups: ReadonlySet<string> }>({
    key: "",
    groups: new Set(),
  });
  const list = useRef<HTMLDivElement>(null);
  const commandsOnly = !fileMode && !step && query.startsWith(">");
  const text = commandsOnly ? query.slice(1).trim() : query.trim();
  const searching = palette && !fileMode && !step && !commandsOnly;
  useArchivedSearch(source, searching, text, state?.archived.searchRevision);
  const automations = useAutomationNames(
    palette && !fileMode && (step === "automation" || (searching && text !== "")),
  );
  const files = useFileMatches(palette, fileMode, fileMode ? query : "");
  useLayoutEffect(() => {
    if (palette && fileMode) input.current?.focus();
  }, [palette, fileMode]);
  const takeInput = useCallback((element: HTMLInputElement | null) => {
    input.current = element;
    element?.focus();
  }, []);
  const highlighted = useKeptHighlight(list, `${step ?? ""}\n${query}`);
  const [openedFor, setOpenedFor] = useState("");
  const mode = palette ? (fileMode ? "files" : "commands") : "";
  const [sameStopTarget, setStopTarget] = useState<() => boolean>();
  const [download, setDownload] = useState<() => void>();
  const [available, setAvailable] = useState<Set<Command>>(() => new Set());
  const [current, setCurrent] = useState<string>();
  if (mode !== openedFor) {
    setOpenedFor(mode);
    if (palette) {
      setStopTarget(() => captureStopTarget());
      const action = downloadAction();
      setDownload(() => action);
      setAvailable(new Set(commands.filter((command) => command.available())));
      setCurrent(openedSession()?.session.id);
      setQuery("");
      setStep(null);
    }
  }
  const openStep = (next: Step | null) => {
    setStep(next);
    setQuery("");
  };
  const canSwitch = useAgentPickerAvailable();
  const filters = filterCommands(state, machines);
  const steps = [
    stepCommand("new-session", (state?.projects.length ?? 0) > 0),
    stepCommand("appearance", true),
    stepCommand("automation", automations.any),
    stepCommand("connection", filters.length > 0),
    stepCommand("snooze", palette && canActOnOpenSession("snooze")),
  ].filter((command) => command.available());
  const known = commands.filter((command) => {
    if (palette && command.id === "session.moveToWorktree") return command.available();
    return palette && command.id === "session.switchAgent" ? canSwitch : available.has(command);
  });
  const every = [...known, ...steps, ...filters];
  const several = useSeveralMachines();
  const expandedGroups =
    expanded.key === `${step ?? ""}\n${query}` ? expanded.groups : new Set<string>();
  const groups: PaletteGroup[] = [];
  if (fileMode) {
    if (files?.paths?.length)
      groups.push({
        value: "Files in this session's folder",
        items: files.paths.map((path) => ({ kind: "file", path })),
      });
  } else if (step) {
    const chosen =
      step === "new-session"
        ? projectGroups(state)
        : step === "appearance"
          ? [{ value: "Colour mode", choices: appearanceChoices() }]
          : step === "automation"
            ? [
                {
                  value: "Automations",
                  choices: automations.names.map((name) => automationChoice(state, name)),
                },
              ]
            : step === "snooze"
              ? [{ value: "Snooze", choices: snoozeChoiceList() }]
              : [{ value: "Connections", choices: connectionChoices(state, machines) }];
    for (const { value, choices } of chosen) {
      const shown = choices.filter((choice) => choiceMatches(choice, text));
      if (shown.length) groups.push({ value, items: choiceItems(shown) });
    }
  } else if (!text && !commandsOnly) {
    const here = current ? sessionGroup(every) : { commands: [], first: true };
    const sessionGroupItems: PaletteGroup = {
      value: "This session",
      items: here.commands.map((command) => ({ kind: "command", command })),
    };
    if (here.commands.length && here.first) groups.push(sessionGroupItems);
    const recent = recentSessions(state?.sessions ?? [], openedSessions(), current);
    if (recent.length)
      groups.push({
        value: "Recent sessions",
        items: recent.map(({ session, at }) => ({
          kind: "session",
          session,
          at,
          project: projectName(state, session.project),
          badge: null,
        })),
      });
    const rest = byUse(every.filter((command) => !here.commands.includes(command)));
    if (rest.length)
      groups.push({
        value: "Commands",
        items: rest.map((command) => ({ kind: "command", command })),
      });
    if (here.commands.length && !here.first) groups.push(sessionGroupItems);
  } else {
    const matched = titleMatchesFirst(
      every.filter((command) => commandMatches(command, text)),
      text,
    );
    const found: PaletteGroup[] = [];
    if (matched.length)
      found.push({
        value: "Commands",
        items: matched.map((command) => ({ kind: "command", command })),
      });
    if (!commandsOnly) {
      const sessions = matchingSessions(state, text, Date.now());
      if (sessions.length) found.push({ value: "Sessions", items: sessionItems(sessions) });
      const projects = (state?.projects ?? [])
        .filter((project) => holdsWords(project.name, text))
        .map((project) => projectChoice(state, project));
      if (projects.length) found.push({ value: "Projects", items: choiceItems(projects) });
      const named = automations.names
        .map((name) => automationChoice(state, name))
        .filter((choice) => choiceMatches(choice, text));
      if (named.length) found.push({ value: "Automations", items: choiceItems(named) });
      const settings = findSettings(text).map(settingChoice);
      if (settings.length) found.push({ value: "Settings", items: choiceItems(settings) });
    }
    groups.push(
      ...limitGroups<PaletteItem, PaletteItem>(found, expandedGroups, (group, count) => ({
        kind: "more",
        group,
        count,
      })),
    );
  }
  const notSearched = searching && text ? unreachable(state) : [];
  const choose = (item: PaletteItem) => {
    if (item.kind === "file") {
      openFile(item.path);
      closePalette({ focus: viewerTarget });
      return;
    }
    if (item.kind === "more") {
      setExpanded({
        key: `${step ?? ""}\n${query}`,
        groups: new Set([...expandedGroups, item.group]),
      });
      return;
    }
    if (item.kind === "choice") {
      item.choice.run();
      return;
    }
    if (item.kind === "command") {
      const { command } = item;
      noteCommand(command.id);
      const next = stepOf(command);
      if (next) {
        openStep(next);
        return;
      }
      if (command.id === "session.stop" && !sameStopTarget?.()) {
        closePalette();
        return;
      }
      runFromPalette(
        command.id === "update.download" && download ? { ...command, run: download } : command,
      );
      return;
    }
    const id = item.session.id;
    openSession(source, item.session);
    focusComposer(id);
    closePalette({ focus: () => composerOf(id) });
  };
  const back = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!step) return;
    if (event.key === "Escape" || (event.key === "Backspace" && query === "")) {
      event.preventDefault();
      event.stopPropagation();
      openStep(null);
    }
  };
  const empty = step
    ? text
      ? `No matches for “${text}”`
      : "Nothing to choose"
    : commandsOnly
      ? "No command matches"
      : `No matches for “${text}”`;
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
          {step ? (
            <>
              <button
                type="button"
                aria-label="Back"
                onClick={() => {
                  openStep(null);
                  input.current?.focus();
                }}
                className="-ml-1 flex size-6 shrink-0 items-center justify-center rounded-md text-muted outline-none hover:bg-hover hover:text-primary focus-visible:ring-2 focus-visible:ring-focus"
              >
                <ArrowLeft aria-hidden className="size-4" strokeWidth={1.75} />
              </button>
              <span className="shrink-0 rounded-sm bg-elevated px-1.5 py-0.5 text-small text-primary">
                {stepTitles[step]}
              </span>
            </>
          ) : (
            <Search aria-hidden className="size-4 shrink-0 text-muted" strokeWidth={1.75} />
          )}
          <Autocomplete.Input
            ref={takeInput}
            aria-label={
              fileMode ? "Go to file" : step ? stepTitles[step] : "Search commands and sessions"
            }
            placeholder={fileMode ? "Go to file" : step ? "Search" : "Search, or > for commands"}
            onKeyDown={back}
            className="h-full min-w-0 flex-1 bg-transparent text-ui text-primary outline-none placeholder:text-subtle"
          />
          <KeyHint>Esc</KeyHint>
        </div>
        <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
          {searching && text && state?.filter !== undefined && (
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
              {groups.length === 0 ? empty : null}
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
                      className="flex h-8 cursor-default items-center gap-2.5 rounded-md px-2.5 text-ui outline-none select-none data-highlighted:bg-hover"
                    >
                      <ItemContent item={item} several={several} />
                    </Autocomplete.Item>
                  )}
                </Autocomplete.Collection>
              </Autocomplete.Group>
            )}
          </Autocomplete.List>
          {(automations.searching && (step === "automation" || (searching && text))) ||
          notSearched.length ? (
            <div role="status" className="px-2.5 py-1 text-small text-subtle">
              {automations.searching ? <p>Searching automations…</p> : null}
              {notSearched.length ? (
                <p>Not searched: {notSearched.join(", ")} (not connected)</p>
              ) : null}
            </div>
          ) : null}
          {files ? (
            <div role="status" className="px-2.5 text-small text-muted">
              {files.message}
              {files.incomplete ? <p>Not every file was searched.</p> : null}
            </div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-4 border-t border-line bg-surface px-3.5 py-2 text-small text-muted">
          <Hint keys="↑↓">Navigate</Hint>
          <Hint keys="↵">{step ? "Choose" : "Run"}</Hint>
          <Hint keys="Esc">{step ? "Back" : "Close"}</Hint>
        </div>
      </Autocomplete.Root>
    </DialogFrame>
  );
}
