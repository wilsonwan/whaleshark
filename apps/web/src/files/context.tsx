import { createContext, useContext, useMemo, useLayoutEffect, type ReactNode } from "react";
import { createMockFilesSource } from "./mock-source";
import { machineOf } from "../composer/drafts";
import { folderOwner } from "../sessions/model";
import { openedSession } from "../sessions/current";
import { useConnection, useSource, type ConnectionStatus } from "../sessions/data";
import { overlayOpen } from "../shell/overlays";
import { showToolsTab } from "../shell/tools-tab";
import { validQuery, type FilesSource } from "./source";
import { FilesStore, Transfers } from "./store";

export function connectionId(status: ConnectionStatus) {
  return status.source === "sample"
    ? 0
    : status.live && status.state.state === "connected"
      ? status.state.connection
      : null;
}

function storesFor(source: FilesSource) {
  const transfers = new Transfers();
  const stores = new Map<string, { branch?: string; store: FilesStore }>();
  return (machine: string, id: string, branch?: string) => {
    const key = JSON.stringify([machine, id]);
    const saved = stores.get(key);
    if (saved && saved.branch === branch) return saved.store;
    const store = new FilesStore(source, id, transfers);
    stores.set(key, { branch, store });
    return store;
  };
}
type Stores = ReturnType<typeof storesFor>;
const FilesContext = createContext<Stores | null>(null);
let current: Stores | null = null;

export function FilesProvider({ source, children }: { source?: FilesSource; children: ReactNode }) {
  const sessions = useSource();
  const { stores } = useMemo(
    () => ({ sessions, stores: storesFor(source ?? createMockFilesSource({})) }),
    [source, sessions],
  );
  useLayoutEffect(() => {
    current = stores;
    return () => {
      current = null;
    };
  }, [stores]);
  return <FilesContext.Provider value={stores}>{children}</FilesContext.Provider>;
}
export function useFiles(id: string, branch?: string) {
  const status = useConnection();
  const stores = useContext(FilesContext)!;
  return { store: stores(machineOf(status), id, branch), connection: connectionId(status) };
}
function opened() {
  const session = openedSession();
  return (
    session &&
    current?.(
      machineOf(session.source.getConnection()),
      session.session.id,
      folderOwner(session.session, session.source.getState()?.sessions).worktree?.branch,
    )
  );
}
export const treeTarget = () =>
  document.querySelector<HTMLElement>('[data-files-tree] [tabindex="0"]') ??
  document.querySelector<HTMLElement>("[data-files-tree]");
export const searchTarget = () => document.querySelector<HTMLInputElement>("[data-files-search]");
export const viewerTarget = () => document.querySelector<HTMLElement>("[data-file-viewer]");
function show(target: () => HTMLElement | null) {
  showToolsTab("files");
  if (!overlayOpen()) queueMicrotask(() => target()?.focus());
}
export function showFiles() {
  opened()?.edit("");
  show(treeTarget);
}
export function searchFiles() {
  const selected = window.getSelection();
  const code = viewerTarget()?.querySelector("code");
  if (
    selected &&
    code?.contains(selected.anchorNode) &&
    selected.anchorNode?.parentElement?.closest("[data-line]")?.contains(selected.focusNode) &&
    validQuery(selected.toString())
  )
    opened()?.edit(selected.toString());
  show(searchTarget);
}
export function refreshFiles() {
  opened()?.refresh();
  showToolsTab("files");
}
export function openFile(path: string) {
  const store = opened();
  if (!store) return;
  store.edit("");
  store.reveal(path);
  store.open(path);
  show(viewerTarget);
}
