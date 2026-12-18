import { PullTools } from "./PullActions";
import { failed } from "../sessions/project-actions";
import type { ForgeThread } from "@whaleshark/protocol";
import { useEffectEvent, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { DiffView } from "../diff/DiffView";
import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import { hiddenDiffText, lineCountsText } from "../git/model";
import { cx } from "../ui/classes";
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
      {page && page.items.length > 0 && (
        <ul
          aria-label="Changed files"
          className="max-h-64 divide-y divide-line overflow-auto rounded-lg border border-line bg-surface"
        >
          {page.items.map((f) => (
            <li key={f.path}>
              <button
                type="button"
                aria-label={plainText(f.path)}
                aria-current={f.path === path || undefined}
                onClick={() => open(f.path)}
                className={cx(
                  "flex w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left text-small hover:bg-hover",
                  f.path === path && "bg-active",
                )}
              >
                <span className="min-w-0 truncate">
                  <PathText text={f.path} />
                  {f.oldPath && (
                    <span className="text-muted">
                      {" from "}
                      <PathText text={f.oldPath} />
                    </span>
                  )}
                </span>
                <span className="ml-auto flex shrink-0 items-center gap-1.5 text-meta">
                  <span className="text-muted">
                    <Revealed controls text={f.change} />
                  </span>
                  {f.binary && <span className="text-muted">binary</span>}
                  {f.additions > 0 && <span className="text-diff-add-fg">+{f.additions}</span>}
                  {f.deletions > 0 && <span className="text-diff-del-fg">−{f.deletions}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {path && (
        <section
          aria-label={"Changes in " + plainText(path)}
          className="overflow-hidden rounded-lg border border-line"
        >
          <h3 className="sticky top-0 z-10 flex h-8 items-center gap-2 border-b border-line bg-canvas px-3 text-small font-medium">
            <span className="min-w-0 truncate">
              <PathText text={path} />
            </span>
            {file && (
              <span className="ml-auto shrink-0 text-meta font-normal text-muted">
                {lineCountsText(file.added, file.removed)}
              </span>
            )}
          </h3>
          {diff.status}
          {file &&
            (file.shown === true ? (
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
              <p className="px-3 py-2 text-small text-muted">
                {file.shown === "unavailable"
                  ? "GitHub does not show this file's changes."
                  : hiddenDiffText[file.shown]}
              </p>
            ))}
        </section>
      )}
    </>
  );
}
