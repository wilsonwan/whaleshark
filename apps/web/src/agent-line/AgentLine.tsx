import { GitBranch } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { gitStoreFor } from "../git/holder";
import { branchLine } from "../git/model";
import { PathText } from "../git/PathText";
import { useGitConnection, useGitSource } from "../git/source";
import { ConnectionIcon } from "../machines/ConnectionIcon";
import { useMachineName } from "../machines/name";
import { agentRunning } from "../sessions/current";
import { useSourceState } from "../sessions/data";
import { folderOwner, type Session } from "../sessions/model";
import { AgentPicker } from "./AgentPicker";
import { ContextMeter } from "./ContextMeter";

function useSessionBranch(session: Session) {
  const source = useGitSource();
  const connection = useGitConnection();
  const worktree = folderOwner(session, useSourceState()?.sessions).worktree;
  const store = gitStoreFor(source, session.id, worktree?.branch);
  const running = agentRunning(session);
  useEffect(() => {
    if (connection === null) return;
    const refresh = () => {
      if (!store.isAttached()) store.refresh();
    };
    if (!running || store.getSnapshot().status.kind === "loading") refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [connection, running, store]);
  const status = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot).status;
  if (status.kind !== "shown") return worktree?.state === "ready" ? worktree.branch : null;
  return status.status.repository ? branchLine(status.status.repository).name : null;
}

export function AgentLine({ session }: { session: Session }) {
  const machine = useMachineName() ?? "this connection";
  const branch = useSessionBranch(session);
  return (
    <div className="flex items-center gap-1 pt-1">
      <div className="flex min-w-0 max-w-[55%] items-center gap-1.5 pl-2 text-small text-muted">
        <ConnectionIcon className="size-3.5 shrink-0" />
        <span className="truncate" title={machine}>
          {machine}
        </span>
        {branch && (
          <>
            <GitBranch aria-hidden className="ml-2 size-3.5 shrink-0" />
            <span className="truncate" title={branch}>
              <PathText text={branch} />
            </span>
          </>
        )}
      </div>
      <AgentPicker session={session} />
      <ContextMeter key={session.agent} session={session} />
    </div>
  );
}
