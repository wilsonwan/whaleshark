import { byteLength, maxBranchNameBytes } from "@whaleshark/protocol";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { composerOf } from "../composer/focus";
import { localMachine, maxErrorTextLength } from "../desktop/server";
import { useMachineName } from "../machines/name";
import { PathText } from "../git/PathText";
import type { GitSource } from "../git/source";
import {
  useSource,
  useSourceState,
  type ConnectionStatus,
  type MoveResult,
  type SessionSource,
  folderOwner,
  type Session,
  type Failure,
  displayTitle,
} from "../sessions";
import { paletteInvoker } from "../shell/overlays";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { CopyReport } from "./CopyNotice";
import { moveReason } from "../sessions/worktree-actions";
import { registerMove } from "./move-command";
import { WorktreeInput } from "./WorktreeInput";
import { UpdateAfter } from "../connection";

interface Target {
  source: SessionSource;
  connection: ConnectionStatus;
  git: GitSource;
  gitConnection: number | null;
  session: Session;
  machine: string;
  path: string;
  invoker: () => HTMLElement | null;
}
interface Report {
  target: Target;
  result: MoveResult;
}

function Identity({ target }: { target: Target }) {
  return (
    <p className="wrap-anywhere">
      <PathText text={displayTitle(target.session.title)} /> · <PathText text={target.machine} /> ·{" "}
      <PathText text={target.path} />
    </p>
  );
}

function Paths({ title, list: { count, paths } }: { title: string; list: MoveResult["left"] }) {
  return (
    <section>
      <h3>
        {title} ({count})
      </h3>
      <ul>
        {paths.map((path, i) => (
          <li key={i}>
            <PathText text={path} />
          </li>
        ))}
      </ul>
      {count > paths.length && <p>{count - paths.length} more</p>}
    </section>
  );
}

function message({ code, message }: Failure) {
  if (code === "unknown_method") return "The server is too old to move a session to a worktree.";
  if (code === "changed") return "Files changed during the move. Nothing was moved. Try again.";
  if (code === "not_connected") return "Not connected. The move was not sent.";
  return Array.from(message.slice(0, 2 * maxErrorTextLength))
    .slice(0, maxErrorTextLength)
    .join("");
}

type Preview = { head?: string; block?: string; failed?: boolean };

function MoveDialog({
  target,
  blocked,
  check,
  close,
  done,
  focus,
  current,
}: {
  target: Target;
  blocked?: string;
  check: () => boolean;
  close: () => void;
  done: (result: MoveResult) => void;
  focus: () => HTMLElement | boolean;
  current?: Session;
}) {
  const { source, session, git } = target;
  const input = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  const [branch, setBranch] = useState("");
  const [attempt, retry] = useState(0);
  const [preview, setPreview] = useState<Preview>();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<Failure>();
  const unknown = ["connection_lost", "timeout", "invalid", "invalid_result"].includes(
    failure?.code ?? "",
  );
  useEffect(() => {
    let active = true;
    const original = () =>
      source.getConnection() === target.connection && git.connection() === target.gitConnection;
    if (!original()) return;
    void git.status(session.id).then((reply) => {
      if (!active || !original()) return;
      if (!reply.ok) return setPreview({ failed: true });
      const repo = reply.value.repository;
      setPreview(
        !repo
          ? { block: "This folder is not a Git repository." }
          : !repo.head
            ? { block: "The repository has no commit yet." }
            : { head: repo.head },
      );
    });
    return () => {
      active = false;
    };
  }, [git, session.id, attempt, source, target]);
  useLayoutEffect(() => {
    if (failure?.code === "invalid_branch" || failure?.code === "branch_exists")
      input.current?.focus();
  }, [failure]);
  const name = branch.trim();
  const long = byteLength(name) > maxBranchNameBytes;
  const disabled = !!blocked || pending || !preview || !!preview.block || long || unknown;
  async function move() {
    if (disabled || lock.current || !check()) return;
    lock.current = true;
    setPending(true);
    setFailure(undefined);
    const reply = await source.moveToWorktree(session.id, name || undefined);
    if (
      reply.ok &&
      source.getConnection() === target.connection &&
      reply.value.session.id === session.id &&
      reply.value.session.machine === session.machine
    )
      return done(reply.value);
    const failure = reply.ok ? { code: "connection_lost", message: "" } : reply.failure;
    if (failure.code === "changed") {
      setPreview(undefined);
      retry((n) => n + 1);
    }
    setFailure(failure);
    lock.current = false;
    setPending(false);
  }
  return (
    <Dialog
      open
      title="Move to worktree"
      size="large"
      initialFocus={input}
      finalFocus={focus}
      showClose={!pending}
      onOpenChange={(open) => {
        if (!open && !lock.current) close();
      }}
      footer={
        <>
          <Button
            disabled={pending}
            onClick={() => {
              if (!lock.current) close();
            }}
          >
            {unknown ? "Close" : "Cancel"}
          </Button>
          <Button
            variant="primary"
            disabled={disabled}
            onClick={(event) => {
              if (event.detail <= 1) void move();
            }}
          >
            Move
          </Button>
        </>
      }
    >
      <Identity target={target} />
      <p>
        All uncommitted changes under this folder move, including changes made outside this session.
        The same session continues in a new worktree on a new branch starting at the current commit.
      </p>
      <p>
        Staged changes stay staged. Other changes stay unstaged. Untracked files that Git doesn’t
        ignore move too and stay untracked. Whaleshark checks the changes in the new worktree before
        removing them from the original folder where it’s safe to do so.
      </p>
      <p>
        Ignored files stay. Those on the folder's copy list are copied subject to the usual checks
        and limits. Changes inside submodules and outside the folder stay behind.
      </p>
      <div aria-live="polite" className="wrap-anywhere">
        {!preview
          ? "Reading the current commit…"
          : preview.failed
            ? "Could not read Git status. The server will check when you move."
            : (preview.block ?? (
                <>
                  Current commit <code>{preview.head}</code>
                </>
              ))}
        {!pending && !unknown && blocked && <p>{blocked}</p>}
        {pending && (
          <p>
            Moving to a worktree… Closing the app does not cancel the move. Clean-up may take longer
            than the app can wait.
          </p>
        )}
        {unknown ? (
          <>
            <p>The outcome of the move is unknown. Check the session before trying again.</p>
            {current && (
              <p>
                {current.worktree ? (
                  <>
                    Directory branch <PathText text={current.worktree.branch} />
                  </>
                ) : (
                  "The directory currently shows the original folder."
                )}
              </p>
            )}
          </>
        ) : (
          failure && (
            <>
              <p role="alert" className="text-error">
                <PathText text={message(failure)} />
              </p>
              <UpdateAfter failure={failure} />
            </>
          )
        )}
      </div>
      <label htmlFor="move-branch">Branch</label>
      <WorktreeInput
        id="move-branch"
        ref={input}
        disabled={pending || unknown}
        value={branch}
        aria-invalid={long}
        aria-describedby="move-help"
        onChange={(event) => setBranch(event.target.value)}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            !event.repeat &&
            !event.nativeEvent.isComposing &&
            event.keyCode !== 229
          ) {
            event.preventDefault();
            void move();
          }
        }}
      />
      <p id="move-help" className={long ? "text-error" : "text-muted"}>
        {long
          ? "Use at most 200 UTF-8 bytes for the branch name."
          : "Optional. Leave blank to name the branch from the session title."}
      </p>
    </Dialog>
  );
}

export function useMove(
  view: string | undefined,
  busy: ReadonlySet<string>,
  gitFor: (machine: string) => GitSource,
) {
  const source = useSource();
  const state = useSourceState();
  const local = useMachineName(localMachine);
  const [target, setTarget] = useState<Target>();
  const [reports, setReports] = useState<Report[]>([]);
  const [waiting, setWaiting] = useState<Target[]>([]);
  const owner = (s: Session) => source.forMachine?.(s.machine) ?? source;
  const matches = (t: Target, s: Session) => t.session.id === s.id && t.source === owner(s);
  function directoryFolder(t: Target) {
    const row = state?.sessions.find(
      (s) => s.id === t.session.id && s.machine === t.session.machine,
    );
    return row && folderOwner(row, state?.sessions);
  }
  const stillWaiting = waiting.filter(
    (t) => owner(t.session) === t.source && !directoryFolder(t)?.worktree,
  );
  if (stillWaiting.length !== waiting.length) setWaiting(stillWaiting);
  function reason(s: Session) {
    if ((target && matches(target, s)) || waiting.some((t) => matches(t, s)))
      return "A move is in progress";
    return moveReason(owner(s), s, busy);
  }
  function open(session: Session, invoker: Target["invoker"]) {
    if (target || reason(session)) return;
    const part = owner(session);
    const data = part.getState();
    const path = data?.projects.find((p) => p.id === session.project)?.path;
    if (!path) return;
    const machine =
      data?.machines.find((m) => m.id === session.machine)?.name ??
      (session.machine === localMachine ? local : session.machine);
    const git = gitFor(session.machine);
    setTarget({
      source: part,
      connection: part.getConnection(),
      git,
      gitConnection: git.connection(),
      session,
      path,
      machine,
      invoker,
    });
  }
  useLayoutEffect(() =>
    registerMove(!!target, (session, run) => {
      if (target || reason(session)) return false;
      if (run) {
        const element = paletteInvoker();
        open(session, () => (element?.isConnected ? element : null));
      }
      return true;
    }),
  );
  function blocked(t: Target) {
    if (
      owner(t.session) !== t.source ||
      t.source.getConnection() !== t.connection ||
      gitFor(t.session.machine) !== t.git ||
      t.git.connection() !== t.gitConnection ||
      t.source.getState()?.projects.find((p) => p.id === t.session.project)?.path !== t.path
    )
      return "The connection or folder changed. Close and review the move again.";
    return moveReason(t.source, t.session, busy);
  }
  const current =
    target && owner(target.session) === target.source ? directoryFolder(target) : undefined;
  const dialogs = (
    <>
      {target && (
        <MoveDialog
          target={target}
          blocked={blocked(target)}
          check={() => !blocked(target)}
          current={current}
          focus={() => target.invoker() ?? composerOf(view ?? "") ?? true}
          close={() => setTarget(undefined)}
          done={(result) => {
            setReports((old) => [...old, { target, result }]);
            setWaiting((old) => [...old, target]);
            setTarget(undefined);
          }}
        />
      )}
      {reports.length > 0 && (
        <div
          aria-live="polite"
          className="floating-layer fixed bottom-4 left-1/2 z-50 max-h-[50dvh] max-w-lg -translate-x-1/2 overflow-auto rounded-card p-3 text-small wrap-anywhere"
        >
          {reports.map(({ target: t, result }, index) => (
            <section key={index}>
              <Identity target={t} />
              <p>
                Moved {result.moved.paths} {result.moved.paths === 1 ? "path" : "paths"} into the
                worktree.
              </p>
              <Paths title="Left in the original folder" list={result.left} />
              <Paths title="Submodules with changes" list={result.submodules} />
              <div className="mb-2 rounded-row border border-line p-2">
                <CopyReport copied={result.copied} />
              </div>
              <Button
                onClick={() => setReports((old) => old.filter((report) => report.target !== t))}
              >
                Dismiss
              </Button>
            </section>
          ))}
        </div>
      )}
    </>
  );
  return { open, reason, dialogs };
}
