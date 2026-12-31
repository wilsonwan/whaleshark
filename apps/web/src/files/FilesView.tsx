import type { SelectionArea as QuoteArea } from "../composer";
import { type ComponentType, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { agentRunning } from "../sessions/current";
import { type Session, SessionFolder, useSessionFolder } from "../sessions";
import { useFiles } from "./context";
import { useFileMarks } from "./marks";
import type { RelocateFolder as FolderRecovery } from "../projects";
import { Search } from "./Search";
import { Tree } from "./Tree";
import { type FilePictureProps, Viewer } from "./Viewer";

export function FilesView({
  session,
  branch,
  Picture,
  SelectionArea,
  RelocateFolder,
}: {
  session: Session;
  branch?: string;
  Picture: ComponentType<FilePictureProps>;
  SelectionArea: typeof QuoteArea;
  RelocateFolder: typeof FolderRecovery;
}) {
  const { store, connection } = useFiles(session.id, branch);
  useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const folder = useSessionFolder(session);
  const marks = useFileMarks(session);
  const rootFailure = store.folders.get("")?.failure;
  const checkFolder =
    (session.worktree && rootFailure) ||
    [...store.expanded].some((path) => store.folders.get(path)?.failure?.code === "not_found");
  const running = agentRunning(session);
  const previous = useRef({ store, running });
  useLayoutEffect(() => {
    if (connection !== null) return store.attach();
  }, [store, connection]);
  useLayoutEffect(() => {
    if (previous.current.store === store && previous.current.running && !running) store.refresh();
    previous.current = { store, running };
  }, [store, running]);
  return (
    <>
      {connection === null ? (
        <p role="status" className="sr-only">
          Not connected
        </p>
      ) : null}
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
      {store.file ? (
        <SelectionArea key={store.file.path} session={session}>
          <SessionFolder value={folder}>
            <Viewer store={store} file={store.file} session={session.id} Picture={Picture} />
          </SessionFolder>
        </SelectionArea>
      ) : null}
    </>
  );
}
