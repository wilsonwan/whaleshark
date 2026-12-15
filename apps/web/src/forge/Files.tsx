import { PullTools } from "./PullActions";
import { failed } from "../sessions/project-actions";
import type { ForgeThread } from "@whaleshark/protocol";
import { useEffectEvent, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { DiffView } from "../diff/DiffView";
import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import { hiddenDiffText, lineCountsText } from "../git/model";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { useRead } from "./reads";
import type { Reply } from "./source";

type Page = Reply<"changedFiles">;
export function appendFiles(previous: Page | undefined, page: Page) {
  const before = previous?.items ?? [];
  const skipped = previous?.unreadable ?? 0;
  const room = 3000 - before.length - skipped;
  const unreadable = skipped + Math.min(room, page.unreadable);
  const items = before.concat(page.items.slice(0, Math.max(0, room - page.unreadable)));
  return {
    items,
    unreadable,
    filesCapped: page.filesCapped || !!previous?.filesCapped,
    next:
      items.length + unreadable >= 3000 || (!page.items.length && !page.unreadable)
        ? null
        : page.next,
  };
}
export function Files({
  number,
  revision,
  threads,
  renderThread,
}: {
  number: number;
  revision: number;
  threads: ForgeThread[];
  renderThread: (thread: ForgeThread) => ReactNode;
}) {
  const tools = useContext(PullTools);
  const load = useRead();
  const diff = useRead();
  const [page, setPage] = useState<Page>();
  const [path, select] = useState<string>();
  const [file, setFile] = useState<Reply<"fileDiff">>();
  function read(previous?: Page, restarted = false) {
    const cursor = previous?.next;
    load.read(
      (forge) =>
        forge.changedFiles({
          number,
          ...(cursor && { cursor }),
          refresh: true,
        }),
      (value) => {
        const next = appendFiles(previous, value);
        if (!page || !next.next) setPage(next);
        if (next.next) read(next, restarted);
      },
      (failure) => {
        if (!cursor || restarted || failure.code !== "invalid_params") return false;
        clearSelection();
        setPage(undefined);
        read(undefined, true);
        return true;
      },
    );
  }
  function clearSelection() {
    diff.cancel();
    tools?.clear();
    select(undefined);
    setFile(undefined);
  }
  const reloadFiles = useEffectEvent(() => {
    diff.cancel();
    read();
  });
  useLayoutEffect(() => {
    reloadFiles();
  }, [revision]);
  const clearMissingFile = useEffectEvent(clearSelection);
  useLayoutEffect(() => {
    if (page && !page.next && path && !page.items.some((f) => f.path === path)) clearMissingFile();
  }, [page, path]);
  function open(next: string) {
    if (next === path && diff.pending()) return;
    tools?.clear();
    select(next);
    if (next !== path) setFile(undefined);
    diff.read(async (forge) => {
      const response = await forge.fileDiff({
        number,
        path: next,
        refresh: true,
      });
      return response.ok && response.value.diff.path !== next
        ? failed<Reply<"fileDiff">>("The returned diff is for a different file.")
        : response;
    }, setFile);
  }
  const markViewed = useEffectEvent(() => tools?.viewed());
  const markLoading = useEffectEvent((stale: boolean) => tools?.loading(stale));
  const clearTools = useEffectEvent(() => tools?.clear());
  useLayoutEffect(() => {
    if (file?.shown === true) markViewed();
  }, [file]);
  useLayoutEffect(() => {
    markLoading(load.stale);
  }, [load.stale]);
  useLayoutEffect(() => () => clearTools(), []);
  const placed = threads.filter((t) => !t.outdated && t.path === path && t.line !== null);
  return (
    <>
      {load.status}
      {page?.filesCapped && <p>GitHub lists only the first 3,000 changed files.</p>}
      {!!page?.unreadable && <p>Unreadable files: {page.unreadable}</p>}
      {page && !page.next && !page.items.length && <p>No readable files.</p>}
      <div className="max-h-64 overflow-auto">
        {page?.items.map((f) => (
          <div key={f.path}>
            <Button aria-label={plainText(f.path)} onClick={() => open(f.path)}>
              <PathText text={f.path} />
            </Button>
            {f.oldPath && (
              <>
                {" "}
                from <PathText text={f.oldPath} />
              </>
            )}{" "}
            <Revealed controls text={f.change} />{" "}
            {f.additions > 0 && <span className="text-diff-add-fg">+{f.additions}</span>}{" "}
            {f.deletions > 0 && <span className="text-diff-del-fg">−{f.deletions}</span>}{" "}
            {f.binary && "Binary file"}
          </div>
        ))}
      </div>
      {path && (
        <h3>
          <PathText text={path} />
        </h3>
      )}
      {diff.status}
      {file && (
        <>
          <p>{lineCountsText(file.added, file.removed)}</p>
          {file.shown === true ? (
            <DiffView
              key={path}
              onSelectLine={diff.stale || load.stale ? undefined : tools?.select}
              path={file.diff.path}
              hunks={file.diff.hunks ?? []}
              full
              annotations={(oldLine, newLine) =>
                placed
                  .filter((t) => t.line === (t.side === "old" ? oldLine : newLine))
                  .map(renderThread)
              }
            />
          ) : (
            <p>
              {file.shown === "unavailable"
                ? "GitHub does not show this file's changes."
                : hiddenDiffText[file.shown]}
            </p>
          )}
        </>
      )}
    </>
  );
}
