import type { SelectionArea as QuoteArea } from "../composer";
import { type ComponentType, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { agentRunning } from "../sessions/current";
import { type Session, SessionFolder, useSessionFolder } from "../sessions";
import type { FileReview } from "../changes";
import { useFiles } from "./context";
import { useFileMarks } from "./marks";
import type { RelocateFolder as FolderRecovery } from "../projects";
import { Button } from "../ui/Button";
import { Search } from "./Search";
import { Tree } from "./Tree";
import { type FilePictureProps, Viewer, complete, filePassage } from "./Viewer";

export function FilesView({
  session,
  branch,
  review,
  Picture,
  SelectionArea,
  RelocateFolder,
}: {
  session: Session;
  branch?: string;
  review: FileReview;
  Picture: ComponentType<FilePictureProps>;
  SelectionArea: typeof QuoteArea;
  RelocateFolder: typeof FolderRecovery;
}) {
  const { store, connection } = useFiles(session.id, branch);
  useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const folder = useSessionFolder(session);
  const { comments, CommentBar } = review;
  const marks = useFileMarks(session);
  const linked = !!store.file?.linkedItem;
  const rootFailure = store.folders.get("")?.failure;
  const checkFolder =
    (session.worktree && rootFailure) ||
    [...store.expanded].some((path) => store.folders.get(path)?.failure?.code === "not_found");
  const running = agentRunning(session);
  const previous = useRef({ store, running });
  useLayoutEffect(() => {
    if (connection !== null) return store.attach(linked ? "file" : "pane");
  }, [store, connection, linked]);
  useLayoutEffect(() => {
    if (previous.current.store === store && previous.current.running && !running) store.refresh();
    previous.current = { store, running };
  }, [store, running]);
  return (
    <>
      {connection === null ? (
        <p role="status" className={linked ? "text-muted" : "sr-only"}>
          Not connected
        </p>
      ) : null}
      {linked ? (
        <Button onClick={() => store.closeLinked()}>Close file</Button>
      ) : (
        <div className={connection === null ? "contents [&>*]:opacity-50" : "contents"}>
          <Search store={store} marks={marks} />
          {!store.query ? (
            <Tree store={store} marks={marks}>
              <RelocateFolder
                key={session.id}
                project={session.project}
                missing={checkFolder ? undefined : rootFailure?.code === "not_found"}
                refresh={store.refresh}
                retry={rootFailure ? () => void store.list("") : undefined}
              />
            </Tree>
          ) : (
            <RelocateFolder
              key={session.id}
              project={session.project}
              missing={
                [store.results, store.found].some(
                  (result) =>
                    result?.ok === false &&
                    (result.failure.code === "not_found" ||
                      result.failure.code === "worktree_missing"),
                )
                  ? undefined
                  : false
              }
              refresh={store.search}
            />
          )}
        </div>
      )}
      {store.file ? (
        <SelectionArea key={store.file.path} session={session}>
          <SessionFolder value={folder}>
            <Viewer
              review={review}
              store={store}
              file={store.file}
              session={session.id}
              Picture={Picture}
            />
          </SessionFolder>
        </SelectionArea>
      ) : null}
      <CommentBar
        session={session}
        comments={comments}
        fileMatches={(comment) => {
          const file = store.file;
          if (!file || file.path !== comment.path || comment.line === null) return;
          if (file.changed) return false;
          if (!complete(file)) return;
          return (
            filePassage(file, comment.startLine ?? comment.line, comment.line)?.code ===
            comment.code
          );
        }}
      />
    </>
  );
}
