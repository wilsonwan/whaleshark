import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { SessionPull } from "../forge";
import type { Session } from "../sessions";
import { Button } from "../ui/Button";
import { ScrollArea } from "../ui/ScrollArea";
import { focusPendingRequest } from "./focus";
import { NoticeLine, useAcknowledgedPublish } from "./GitView";
import { gitStoreFor } from "./holder";
import type { Moment } from "./model";
import { PublishForm } from "./PublishForm";
import { PullRequestSection, PullRequestUpdates } from "./PullRequestSection";
import { useGitConnection, useGitSource, type GitRepository } from "./source";
import type { GitSnapshot, GitStore } from "./store";
import { UpdateAfter } from "../connection";

/** What the tab knows of the session's folder. `repository` is null while it is not read. */
export interface GitScene {
  store: GitStore;
  snapshot: GitSnapshot;
  repository: GitRepository | null;
  moment: Moment;
}

/**
  The session's main pull request and the Publish form. `content` takes the place of the pull
  request, and Publish is then offered only with `publishes`.
*/
export function MainPullRequest({
  session,
  branch,
  top,
  content,
  publishes = false,
}: {
  session: Session;
  branch?: string;
  top?: ReactNode;
  content?: (git: GitScene) => ReactNode;
  publishes?: boolean;
}) {
  const source = useGitSource();
  useSyncExternalStore(source.subscribeConnection, source.machine, source.machine);
  const store = gitStoreFor(source, session.id, session.project, branch);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const connected = useGitConnection() !== null;
  useEffect(() => store.attach({ showsMessage: false }), [store]);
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
      {!snapshot.form && top}
      {connected && status.kind === "loading" ? (
        <p role="status" className="px-3 py-2 text-muted">
          Reading the pull request…
        </p>
      ) : null}
      {connected && status.kind === "failed" ? (
        <div className="flex flex-col items-start gap-2 px-3 py-2">
          <p className="text-error">{status.failure.message}</p>
          <UpdateAfter failure={status.failure} updated={store.retry} />
          <Button onClick={store.retry}>Try again</Button>
        </div>
      ) : null}
      {shown && !repository ? (
        <p className="px-3 py-2 text-muted">This folder is not a Git repository.</p>
      ) : null}
      {repository ? (
        <>
          {(!content || publishes) && (
            <PullRequestSection
              session={session}
              store={store}
              snapshot={snapshot}
              repository={repository}
              moment={moment}
              inForge={inForge || !!content}
            />
          )}
          <NoticeLine snapshot={snapshot} />
          {!snapshot.form && !content && (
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
      {!snapshot.form && content?.({ store, snapshot, repository, moment })}
    </ScrollArea>
  );
}
