import { Menu, MenuItem } from "../ui/Menu";
import { X, ChevronDown, Plus, Bot, Keyboard, Clock } from "lucide-react";
import {
  lazy,
  Suspense,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  commandPagesFeature,
  runnableCommands,
  folderCommandsFeature,
  windowsShellFeature,
  type FolderCommand,
  type Terminal,
} from "@whaleshark/protocol";
import { machineOf } from "../composer/drafts";
import type { Excerpt } from "../composer";
import { connectionSummary, UpdateAfter } from "../connection";
import { plainText } from "../git/paths";
import { beginCommandPage, useDiscovery, useOpenAddress } from "../browser";
import type { View } from "../history";
import {
  connectionId,
  hasFeature,
  openedSession,
  splitId,
  useFromSource,
  useSource,
  useConnection,
  useSourceState,
  type Session,
  type SessionSource,
  type SourceState,
  ready,
} from "../sessions";

import type { RelocateFolder as FolderRecovery } from "../projects";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Tabs } from "../ui/Tabs";
import {
  closeAndMoveFocus,
  startTerminal,
  newTerminal,
  requestFocus,
  toggleTerminals,
  useTerminals,
  viewKey,
} from "./context";
import { showToolsTab } from "../shell";
import { goneWorktree, goneWorktreeText } from "../worktrees/gone";
import { exitText, lostText, terminalList } from "./list";

const Screen = lazy(() => import("./Screen"));
type Ask = ((excerpt: Excerpt) => void) | null;

const emptyLook = "m-auto flex flex-col items-center gap-2 p-4 text-center text-muted";
const hide = <IconButton label="Close bottom pane" icon={<X />} onClick={toggleTerminals} />;

function useTyping(records: Terminal[]) {
  const [, tick] = useState(0);
  const now = Date.now();
  const remaining = records
    .flatMap((t) => (t.agentInputAt === null ? [] : [t.agentInputAt + 5000 - now]))
    .filter((ms) => ms > 0);
  const wait = Math.min(...remaining);
  useLayoutEffect(() => {
    if (!Number.isFinite(wait)) return;
    const timer = setTimeout(() => tick((n) => n + 1), Math.min(wait, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [wait, now]);
  return (t: Terminal) => t.agentInputAt !== null && now < t.agentInputAt + 5000;
}

type MenuCommands = readonly { id: string; command: FolderCommand; shortcut?: string }[];

function SessionTerminals({
  session,
  commands,
  machine,
  id,
  ask,
  RelocateFolder,
}: {
  RelocateFolder: typeof FolderRecovery;
  ask: Ask;
  commands: MenuCommands;
  session: Session;
  machine: string;
  id: string;
}) {
  const context = useTerminals();
  const status = useConnection();
  const connection = connectionId(status);
  const sessions = useSource();
  const raw = sessions.forMachine ? splitId(session.id)!.id : session.id;
  const list = useMemo(() => terminalList(raw, context.selection(id)), [context, id, raw]);
  useSyncExternalStore(list.subscribe, list.snapshot);
  const archived = session.archivedAt !== null;
  const discovery = useDiscovery();
  const canOpenPages =
    !!useOpenAddress(session) && discovery.enabled && hasFeature(status, commandPagesFeature);
  const project = useSourceState()?.projects.find(({ id }) => id === session.project);
  const saved = useMemo(() => runnableCommands(project), [project]);
  useLayoutEffect(() => {
    context.selection(id).started = (command, terminal) => {
      const page = saved?.find((c) => c.name === command.name && c.line === command.line)?.page;
      if (!page || !canOpenPages || openedSession()?.session.id !== session.id) return;
      beginCommandPage(session.id, { command, address: new URL(page), terminal });
      showToolsTab("browser", { keepFocus: true });
    };
  }, [context, id, saved, canOpenPages, session.id]);
  useLayoutEffect(() => {
    context.shown = list;
    const request = context.request;
    context.request = undefined;
    const start =
      request?.key === id && request.connection === connection && !archived
        ? request.create
        : undefined;
    if (document.activeElement?.matches("[data-terminal-input]")) requestFocus();
    const stop =
      connection === null
        ? undefined
        : list.connect(
            context.source(machine, connection, raw),
            start,
            sessions.forMachine?.(machine) ?? sessions,
          );
    return () => {
      context.shown = undefined;
      context.focus = undefined;
      stop?.();
    };
  }, [connection, id, list, context, machine, raw, archived, sessions]);
  const {
    records,
    selected,
    listed,
    listing,
    starting,
    confirmation,
    notice,
    announcement,
    error,
    startFailure,
    port,
  } = list.state;
  const typing = useTyping(records);
  const cancel = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<HTMLDivElement | null>(null);
  const live = connection !== null;
  const tabs = records.map((t) => {
    const agent = t.startedBy === "agent";
    const name = plainText(t.name);
    const title = t.title ? plainText(t.title) : undefined;
    const state = t.state === "running" ? "" : ", " + t.state;
    return {
      value: t.id,
      name: name + (agent ? ", agent" : "") + (typing(t) ? ", agent typing" : "") + state,
      label: (
        <span className="inline-flex items-center gap-1" title={title}>
          {name} {agent ? <Bot aria-hidden /> : null} {typing(t) ? <Keyboard aria-hidden /> : null}{" "}
          {t.state === "exited" ? exitText(t) : t.state === "lost" ? "Lost" : ""}
        </span>
      ),
      after: (
        <IconButton
          className="terminal-close"
          disabled={!live}
          label={"Close " + name}
          icon={<X />}
          onClick={() => void list.close(t)}
        />
      ),
    };
  });
  const controls = (
    <div className="flex shrink-0 items-center gap-0.5">
      <div ref={setMenu} />
      <IconButton
        label="New terminal"
        icon={starting || listing ? <Clock /> : <Plus />}
        disabled={!live || archived || starting || listing}
        onClick={newTerminal}
      />
      <TerminalCommands commands={commands} disabled={!live || listing || starting} />
      {hide}
    </div>
  );
  return (
    <>
      {selected ? (
        <Tabs
          aria-label="Terminals"
          className="shrink-0"
          value={selected.id}
          tabs={tabs}
          bar={{
            drags: false,
            takesFocus: true,
            className: "@container h-8 bg-fill px-2",
            end: controls,
          }}
          onValueChange={(value) => {
            requestFocus();
            list.select(value);
          }}
        />
      ) : (
        <div className="flex h-8 shrink-0 items-center justify-end bg-fill px-2">{controls}</div>
      )}
      <div className="sr-only" aria-live="polite">
        <span key={announcement.id}>{announcement.text}</span>
      </div>
      {!live ? (
        <p className={selected ? "sr-only" : emptyLook} role="status">
          Not connected · {connectionSummary(status).text}
        </p>
      ) : (
        <>
          {listing ? (
            <p className="sr-only" role="status">
              Listing terminals…
            </p>
          ) : null}
          {starting ? (
            <p className="sr-only" role="status">
              Starting terminal…
            </p>
          ) : null}
          {error ? (
            <div>
              {plainText(error.message)}{" "}
              <Button onClick={() => void list.refresh()}>Try again</Button>
              <UpdateAfter failure={error} updated={() => void list.refresh()} />
            </div>
          ) : null}
          {startFailure ? (
            <p>
              {plainText(startFailure.message)}{" "}
              {!error ? (
                <Button
                  disabled={listing || archived}
                  onClick={() => startTerminal(startFailure.command)}
                >
                  Try again
                </Button>
              ) : null}
            </p>
          ) : null}
          <RelocateFolder
            project={session.project}
            missing={startFailure?.code === "not_found" ? undefined : false}
            refresh={() => void list.create(startFailure?.command)}
          />
          {notice ? <p role="alert">{plainText(notice.message)}</p> : null}
        </>
      )}
      {hasFeature(status, windowsShellFeature) && selected?.shellWarning ? (
        <p role="status" className="shrink-0">
          {plainText(selected.shellWarning)}
        </p>
      ) : null}
      {selected?.state === "exited" ? <p>Process {exitText(selected)}</p> : null}
      {selected?.state === "lost" ? (
        <p>{lostText}</p>
      ) : selected ? (
        <Suspense
          fallback={
            <p className="sr-only" role="status">
              Attaching…
            </p>
          }
        >
          <Screen
            key={selected.id + ":" + selected.createdAt}
            list={list}
            session={session}
            record={selected}
            port={live ? port : undefined}
            menu={menu}
            ask={ask}
          />
        </Suspense>
      ) : live && listed && !listing && !starting && !error && !startFailure ? (
        <div className={emptyLook}>
          <p>This session has no terminal.</p>
          {archived ? null : <Button onClick={newTerminal}>Start a terminal</Button>}
        </div>
      ) : null}
      {confirmation && live ? (
        <Dialog
          open
          title={"Close " + plainText(confirmation.name) + "?"}
          description="Its shell and anything running in it will be stopped."
          initialFocus={cancel}
          onOpenChange={(open) => {
            if (!open) list.cancel();
          }}
          footer={
            <>
              <Button ref={cancel} onClick={list.cancel}>
                Cancel
              </Button>
              <Button onClick={() => void closeAndMoveFocus(list, confirmation, true)}>
                Close
              </Button>
            </>
          }
        />
      ) : null}
    </>
  );
}

export function TerminalPane({
  session,
  commands,
  ask,
  RelocateFolder,
}: {
  session: Session | null;
  ask: Ask;
  commands: MenuCommands;
  RelocateFolder: typeof FolderRecovery;
}) {
  const machine = machineOf(useConnection());
  const sessions = useSourceState()?.sessions;
  if (!session)
    return (
      <>
        <div className="flex h-9 shrink-0 justify-end bg-fill px-2">{hide}</div>
        <p className={emptyLook}>Open a session to use a terminal</p>
      </>
    );
  const gone = goneWorktree(session, sessions);
  if (gone)
    return (
      <>
        <div className="flex h-9 shrink-0 justify-end bg-fill px-2">{hide}</div>
        <p className={emptyLook}>{goneWorktreeText[gone]}</p>
      </>
    );
  const id = viewKey(machine, session.id);
  return (
    <SessionTerminals
      key={id}
      id={id}
      machine={machine}
      session={session}
      commands={commands}
      ask={ask}
      RelocateFolder={RelocateFolder}
    />
  );
}

function savedFolderCommands(
  source: SessionSource,
  state: SourceState | undefined,
  session: Session,
) {
  if (session.archivedAt !== null || goneWorktree(session, state?.sessions)) return;
  const machine = source.forMachine?.(session.machine) ?? source;
  const connection = machine.getConnection();
  if (!ready(connection) || !hasFeature(connection, folderCommandsFeature)) return;
  return state?.projects.find((p) => p.id === session.project && p.machine === session.machine);
}

function commandItems(session: Session, project: Parameters<typeof runnableCommands>[0]) {
  return runnableCommands(project).map((command) => ({
    machine: session.machine,
    id: "terminal.saved." + JSON.stringify([session.machine, session.project, command.name]),
    command,
  }));
}

export function folderCommandsOf(
  source: SessionSource,
  state: SourceState | undefined,
  view: View,
) {
  const session = view.kind === "session" && state?.sessions.find((s) => s.id === view.id);
  return session ? commandItems(session, savedFolderCommands(source, state, session)) : [];
}

export function useSessionFolderCommands(session: Session) {
  const source = useSource();
  const commands = useFromSource((state) => savedFolderCommands(source, state, session));
  return commandItems(session, commands);
}

export function TerminalCommands({
  commands,
  disabled = false,
}: {
  commands: MenuCommands;
  disabled?: boolean;
}) {
  if (!commands.length) return null;
  return (
    <Menu
      align="end"
      wide
      trigger={<IconButton label="Terminal commands" icon={<ChevronDown />} disabled={disabled} />}
    >
      {commands.map(({ id, command, shortcut }) => (
        <MenuItem
          key={id}
          hint={shortcut}
          detail={command.line}
          onClick={() => startTerminal(command)}
        >
          {command.name}
        </MenuItem>
      ))}
    </Menu>
  );
}
