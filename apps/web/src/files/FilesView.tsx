import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { agentRunning } from "../sessions/current";
import type { Session } from "../sessions/model";
import { useFiles } from "./context";
import { Search } from "./Search";
import { Tree } from "./Tree";
import { Viewer } from "./Viewer";

export function FilesView({ session, branch }: { session: Session; branch?: string }) {
  const { store, connection } = useFiles(session.id, branch);
  useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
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
        <Search store={store} />
        {!store.query ? <Tree store={store} /> : null}
      </div>
      {store.file ? <Viewer store={store} file={store.file} /> : null}
    </>
  );
}
