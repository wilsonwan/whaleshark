import { createContext, useContext, useMemo, useLayoutEffect, type ReactNode } from "react";
import { createMockFilesSource } from "./mock-source";
import { machineOf } from "../composer/drafts";
import { connectionId, folderOwner, useFromSource, useConnection, useSource } from "../sessions";
import { openedSession } from "../sessions/current";
import { overlayOpen } from "../shell/overlays";
import { showToolsTab } from "../shell/tools-tab";
import { validQuery, type FilesSource } from "./source";
import { FilesStore, Transfers } from "./store";

function storesFor(source: FilesSource) {
  const transfers = new Transfers();
  const stores = new Map<string, { place: string; store: FilesStore }>();
  return (machine: string, id: string, project?: string, branch?: string) => {
    const key = JSON.stringify([machine, id]);
    const place = JSON.stringify([project, branch]);
    const saved = stores.get(key);
    if (saved && saved.place === place) return saved.store;
    const store = new FilesStore(source, id, transfers);
    stores.set(key, { place, store });
    return store;
  };
}
type Stores = ReturnType<typeof storesFor>;
const FilesContext = createContext<Stores | null>(null);
export const MoveToFiles = createContext<(() => void) | null>(null);
export { SessionFolder } from "../sessions";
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
export function useFiles(id: string, branch: string | undefined) {
  const status = useConnection();
  const stores = useContext(FilesContext)!;
  const project = useFromSource((state) => state?.sessions.find((row) => row.id === id)?.project);
  return {
    store: stores(machineOf(status), id, project, branch),
    connection: connectionId(status),
  };
}
function opened() {
  const session = openedSession();
  return (
    session &&
    current?.(
      machineOf(session.source.getConnection()),
      session.session.id,
      session.session.project,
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
  opened()?.closeLinked();
  opened()?.edit("");
  show(treeTarget);
}
export function searchFiles() {
  const store = opened();
  const selected = store?.file?.linkedItem ? null : window.getSelection();
  store?.closeLinked();
  const anchor = selected?.anchorNode;
  const element = anchor instanceof Element ? anchor : anchor?.parentElement;
  const block = element?.closest("[data-line], [data-leaf]:not(tr), th, td");
  if (
    selected &&
    block?.contains(selected.focusNode) &&
    viewerTarget()?.contains(block) &&
    validQuery(selected.toString())
  )
    store?.edit(selected.toString());
  show(searchTarget);
}
export function refreshFiles() {
  opened()?.refresh();
  showToolsTab("files");
}
export function openFile(path: string, line?: number, linkedItem?: string) {
  const store = opened();
  if (!store) return;
  store.edit("");
  if (!linkedItem) store.reveal(path);
  store.open(path, line, linkedItem);
  show(viewerTarget);
}

export const currentFiles = (store: FilesStore) => opened() === store;

export function openFolder(path: string) {
  const store = opened();
  if (!store) return;
  store.edit("");
  store.closeLinked();
  store.reveal(path, true);
  show(treeTarget);
}
