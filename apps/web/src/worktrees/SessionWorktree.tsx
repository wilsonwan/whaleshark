import { GitBranch, Info, Trash2 } from "lucide-react";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { composerOf } from "../composer/focus";
import { commandById, runCommand } from "../commands/registry";
import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import { chooseTarget } from "../new-session/start";
import { remember } from "../new-session/memory";
import { useRowActions } from "../sessions/ActionNotice";
import { agentRunning } from "../sessions/current";
import {
  SourceProvider,
  useConnection,
  useSource,
  useSourceState,
  type ConnectionStatus,
  type SessionSource,
} from "../sessions/data";
import { folderOwner, type Session } from "../sessions/model";
import { Button } from "../ui/Button";
import { Menu, MenuItem } from "../ui/Menu";
import { useGitSource, type GitSource } from "../git/source";
import { useMove } from "./Move";
import { Details } from "./Details";
import { Removal } from "./Removal";

type DialogKind = "details" | "remove";
type Invoker = () => HTMLElement | null;
interface Target {
  machine: string;
  source: SessionSource;
  connection: ConnectionStatus;
  view?: string;
  kind: DialogKind;
  id: string;
  branch: string;
  invoker: Invoker;
}

const Actions = createContext<{
  move: ReturnType<typeof useMove>;
  rows: ReturnType<typeof useRowActions>;
  open: (kind: DialogKind, session: Session, invoker: Invoker) => void;
} | null>(null);

export function useSessionActions() {
  const actions = useContext(Actions);
  if (!actions) throw new Error("No session actions");
  return actions;
}

export function WorktreeDialogs({
  gitFor,
  view,
  children,
}: {
  gitFor?: (machine: string) => GitSource;
  view?: string;
  children: ReactNode;
}) {
  const source = useSource();
  const connection = useConnection();
  const state = useSourceState();
  const rows = useRowActions();
  const git = useGitSource();
  const move = useMove(view, rows.busy, gitFor ?? (() => git));
  const [target, setTarget] = useState<Target>();
  const [left, setLeft] = useState<Target>();
  const owner = (session: Session) => source.forMachine?.(session.machine) ?? source;
  const here = (request: Target) =>
    request.connection === (source.forMachine ? request.source.getConnection() : connection) &&
    (source.forMachine?.(request.machine) ?? source) === request.source;
  const session = target && state?.sessions.find((s) => s.id === target.id);
  if (
    target &&
    (!here(target) || view !== target.view || session?.worktree?.branch !== target.branch)
  )
    setTarget(undefined);
  if (left && !here(left)) setLeft(undefined);
  const open = (kind: DialogKind, session: Session, invoker: Invoker) => {
    if (!session.worktree || rows.busy.has(session.id)) return;
    setTarget({
      kind,
      id: session.id,
      branch: session.worktree.branch,
      view,
      machine: session.machine,
      source: owner(session),
      connection: owner(session).getConnection(),
      invoker,
    });
  };
  const close = (folderLeft = false) => {
    if (folderLeft && target && here(target)) setLeft(target);
    setTarget((current) => (current === target ? undefined : current));
  };
  const focus = () => target?.invoker() ?? composerOf(view ?? "") ?? true;
  return (
    <Actions.Provider value={{ rows, open, move }}>
      {children}
      {move.dialogs}
      {target && session && (
        <SourceProvider source={target.source}>
          {target.kind === "details" ? (
            <Details key={session.worktree?.state} id={session.id} close={close} focus={focus} />
          ) : (
            <Removal
              session={session}
              close={close}
              busy={rows.busy.has(session.id)}
              focus={focus}
            />
          )}
        </SourceProvider>
      )}
      {left && (
        <div
          aria-live="polite"
          className="floating-layer fixed bottom-4 left-1/2 z-50 flex max-w-lg -translate-x-1/2 items-center gap-2 rounded-card p-3 text-small wrap-anywhere"
        >
          <p>
            Files remain at the worktree path for <PathText text={left.branch} />.
          </p>
          <Button onClick={() => setLeft(undefined)}>Dismiss</Button>
        </div>
      )}
    </Actions.Provider>
  );
}

function useActions(session: Session) {
  const { rows, open } = useSessionActions();
  const fallback = useConnection();
  const state = useSourceState();
  const connection = state?.machines.find((m) => m.id === session.machine)?.connection ?? fallback;
  const busy = rows.busy.has(session.id) || (connection.source === "server" && !connection.live);
  const working = agentRunning(session);
  return {
    open,
    busy,
    worktree: folderOwner(session, state?.sessions).worktree,
    disabled: busy || working,
    reason: working ? "The session is working" : undefined,
  };
}

export function WorktreeItems({ session, invoker }: { session: Session; invoker: Invoker }) {
  const { busy, disabled, reason, open, worktree } = useActions(session);
  const { move } = useSessionActions();
  if (!session.worktree) {
    if (session.archivedAt !== null || worktree) return null;
    const why = move.reason(session);
    return (
      <>
        <MenuItem
          icon={<GitBranch />}
          disabled={!!why}
          aria-description={why}
          onClick={() => move.open(session, invoker)}
        >
          Move to worktree…
        </MenuItem>
        {why && <p className="px-2 text-small text-muted">{why}</p>}
      </>
    );
  }
  return (
    <>
      <MenuItem icon={<Info />} disabled={busy} onClick={() => open("details", session, invoker)}>
        Worktree details
      </MenuItem>
      {session.worktree.state !== "removed" && (
        <>
          <MenuItem
            icon={<Trash2 />}
            disabled={disabled}
            aria-description={reason}
            onClick={() => open("remove", session, invoker)}
          >
            Remove worktree…
          </MenuItem>
          {reason && <p className="px-2 text-small text-muted">{reason}</p>}
        </>
      )}
    </>
  );
}

export function BranchMenu({ session }: { session: Session }) {
  const trigger = useRef<HTMLButtonElement>(null);
  if (!session.worktree) return null;
  const { branch } = session.worktree;
  return (
    <Menu
      trigger={
        <Button
          ref={trigger}
          className="max-w-[40%] px-2! font-normal! text-muted! not-hover:not-data-popup-open:bg-transparent!"
          icon={<GitBranch />}
          aria-label={"Branch " + plainText(branch)}
          title={plainText(branch)}
        >
          <PathText text={branch} />
        </Button>
      }
    >
      <WorktreeItems session={session} invoker={() => trigger.current} />
    </Menu>
  );
}

export function WorktreeNotice({ session }: { session: Session }) {
  const source = useSource();
  const { disabled, reason, open } = useActions(session);
  const button = useRef<HTMLButtonElement>(null);
  if (!session.worktree || session.worktree.state === "ready") return null;
  return (
    <div aria-live="polite" className="mb-2 flex flex-wrap items-center gap-2 text-small">
      {session.worktree.state === "missing" ? (
        <>
          <p>This session's worktree is gone.</p>
          <Button
            ref={button}
            disabled={disabled}
            aria-description={reason}
            onClick={() => open("remove", session, () => button.current)}
          >
            Remove worktree…
          </Button>
          {reason && <p>{reason}</p>}
        </>
      ) : (
        <>
          <p>This session's worktree was removed. Start a new session to keep working.</p>
          <Button
            onClick={() => {
              if (source.machineId) chooseTarget(source.machineId, session.project);
              else remember({ project: session.project });
              runCommand(commandById("session.new"));
            }}
          >
            New session
          </Button>
        </>
      )}
    </div>
  );
}
