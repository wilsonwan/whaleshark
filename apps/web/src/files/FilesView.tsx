import { type ComponentType, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { agentRunning } from "../sessions/current";
import type { Session } from "../sessions";
import { useFiles } from "./context";
import { useFileMarks } from "./marks";
import { Search } from "./Search";
import { Tree } from "./Tree";
import { type FilePictureProps, Viewer } from "./Viewer";

export function FilesView({
  session,
  branch,
  Picture,
}: {
  session: Session;
  branch?: string;
  Picture: ComponentType<FilePictureProps>;
}) {
  const { store, connection } = useFiles(session.id, branch);
  useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const marks = useFileMarks(session);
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
        {!store.query ? <Tree store={store} marks={marks} /> : null}
      </div>
      {store.file ? (
        <Viewer store={store} file={store.file} session={session.id} Picture={Picture} />
      ) : null}
    </>
  );
}
