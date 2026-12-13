import type { ForgeThread } from "@whaleshark/protocol";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { DiffView } from "../diff/DiffView";
import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import { hiddenDiffText, lineCountsText } from "../git/model";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { useForge, useRead } from "./reads";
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
  refresh,
  threads,
  renderThread,
}: {
  number: number;
  refresh: boolean;
  threads: ForgeThread[];
  renderThread: (thread: ForgeThread) => ReactNode;
}) {
  const { forge } = useForge();
  const load = useRead();
  const diff = useRead();
  const [page, setPage] = useState<Page>();
  const [path, select] = useState<string>();
  const [file, setFile] = useState<Reply<"fileDiff">>();
  function read(previous?: Page, restarted = false) {
    const cursor = previous?.next;
    load.read(
      () =>
        forge.changedFiles({
          number,
          ...(cursor ? { cursor } : refresh || restarted ? { refresh: true } : {}),
        }),
      (value) => {
        const next = appendFiles(previous, value);
        setPage(next);
        if (next.next) read(next, restarted);
      },
      (failure) => {
        if (!cursor || restarted || failure.code !== "invalid_params") return false;
        diff.cancel();
        select(undefined);
        setFile(undefined);
        setPage(undefined);
        read(undefined, true);
        return true;
      },
    );
  }
  useLayoutEffect(() => {
    read();
  }, []);
  function open(next: string) {
    if (next === path && diff.pending()) return;
    select(next);
    if (next !== path) setFile(undefined);
    diff.read(
      () => forge.fileDiff({ number, path: next, ...(refresh && { refresh: true }) }),
      setFile,
    );
  }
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
            <Revealed controls text={f.change} /> +{f.additions} −{f.deletions}{" "}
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
