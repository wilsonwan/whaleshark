import { useEffect, useState, useSyncExternalStore } from "react";
import { SessionPull } from "../forge/SessionPull";
import type { Session } from "../sessions/model";
import { Button } from "../ui/Button";
import { ScrollArea } from "../ui/ScrollArea";
import { focusPendingRequest } from "./focus";
import { NoticeLine, useAcknowledgedPublish } from "./GitView";
import { gitStoreFor } from "./holder";
import type { Moment } from "./model";
import { PublishForm } from "./PublishForm";
import { PullRequestSection, PullRequestUpdates } from "./PullRequestSection";
import { useGitConnection, useGitSource } from "./source";

export function PullRequestView({ session, branch }: { session: Session; branch?: string }) {
  const source = useGitSource();
  useSyncExternalStore(source.subscribeConnection, source.machine, source.machine);
  const store = gitStoreFor(source, session.id, branch);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const connected = useGitConnection() !== null;
  useEffect(() => store.attach(), [store]);
  useEffect(focusPendingRequest);
  const [forgeShown, setForgeShown] = useState(false);
  const { status } = snapshot;
  const last =
    status.kind === "shown" ? status.status : status.kind === "failed" ? status.lastShown : null;
  const shown = !connected || snapshot.form || status.kind === "shown" ? last : null;
  const repository = shown?.repository ?? null;
  useAcknowledgedPublish(store, snapshot, !!repository);
  const moment: Moment = {
    connected: connected && status.kind === "shown",
    running: snapshot.running !== null,
  };
  const linked = snapshot.reading?.pullRequest?.number;
  const inForge = forgeShown && linked !== undefined && session.pullRequest?.number === linked;
  return (
    <ScrollArea className="flex-1">
      {connected && status.kind === "loading" ? (
        <p role="status" className="px-3 py-2 text-muted">
          Reading the pull request…
        </p>
      ) : null}
      {connected && status.kind === "failed" ? (
        <div className="flex flex-col items-start gap-2 px-3 py-2">
          <p className="text-error">{status.failure.message}</p>
          <Button onClick={store.retry}>Try again</Button>
        </div>
      ) : null}
      {shown && !repository ? (
        <p className="px-3 py-2 text-muted">This folder is not a Git repository.</p>
      ) : null}
      {repository ? (
        <>
          <PullRequestSection
            session={session}
            store={store}
            snapshot={snapshot}
            repository={repository}
            moment={moment}
            inForge={inForge}
          />
          <NoticeLine snapshot={snapshot} />
          {!snapshot.form && (
            <SessionPull
              session={session}
              onShown={setForgeShown}
              onRefresh={() => store.readPullRequest("force")}
              extras={
                <PullRequestUpdates
                  session={session}
                  store={store}
                  snapshot={snapshot}
                  repository={repository}
                  moment={moment}
                />
              }
            />
          )}
          {snapshot.form ? (
            <PublishForm
              store={store}
              snapshot={snapshot}
              repository={repository}
              moment={moment}
            />
          ) : null}
        </>
      ) : null}
    </ScrollArea>
  );
}
