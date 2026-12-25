import { PullTools } from "./PullActions";
import { failed } from "../sessions";
import type { ForgeThread } from "@whaleshark/protocol";
import { useEffectEvent, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { DiffView } from "../diff";
import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import { hiddenDiffText, lineCountsText } from "../git/model";
import { Markdown } from "../markdown";
import { Checkbox } from "../ui/Checkbox";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { useRead } from "./reads";
import type { Reply, Request } from "./source";

type Comparison = NonNullable<Request<"changedFiles">["comparison"]>;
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
  comparison,
  revision,
  threads,
  renderThread,
}: {
  number: number;
  comparison: Comparison;
  revision: number;
  threads: ForgeThread[];
  renderThread: (thread: ForgeThread) => ReactNode;
}) {
  const tools = useContext(PullTools);
  const load = useRead();
  const [loaded, setLoaded] = useState<{ comparison: Comparison; page: Page }>();
  const page =
    loaded?.comparison.headCommit === comparison.headCommit &&
    loaded.comparison.base === comparison.base
      ? loaded.page
      : undefined;
  const [expanded, setExpanded] = useState(new Set<string>());
  function expand(path: string, open: boolean) {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (open) next.add(path);
      else next.delete(path);
      return next;
    });
  }
  function read(previous?: Page, restarted = false) {
    const cursor = previous?.next;
    load.read(
      (forge) =>
        forge.changedFiles({
          number,
          comparison,
          ...(cursor && { cursor }),
          refresh: true,
        }),
      (value) => {
        const next = appendFiles(previous, value);
        if (!page || !next.next) setLoaded({ comparison, page: next });
        if (next.next) read(next, restarted);
      },
      (failure) => {
        if (!cursor || restarted || failure.code !== "invalid_params") return false;
        tools?.clear();
        setLoaded(undefined);
        read(undefined, true);
        return true;
      },
    );
  }
  const reloadFiles = useEffectEvent(() => read());
  useLayoutEffect(() => {
    reloadFiles();
  }, [revision]);
  const markLoading = useEffectEvent((stale: boolean) => tools?.loading(stale));
  useLayoutEffect(() => {
    markLoading(load.stale);
  }, [load.stale]);
  const ticked = page?.items.filter((f) => tools?.reviewed.has(f.path)).length ?? 0;
  return (
    <div className="flex flex-col gap-2">
      {load.status}
      {page?.filesCapped && <p>GitHub lists only the first 3,000 changed files.</p>}
      {!!page?.unreadable && <p>Unreadable files: {page.unreadable}</p>}
      {page && !page.next && !page.items.length && <p>No readable files.</p>}
      {ticked > 0 && (
        <p className="text-small text-muted">
          {ticked} of {page!.items.length} reviewed
        </p>
      )}
      {page && page.items.length > 0 && (
        <ul aria-label="Changed files" className="flex flex-col gap-1">
          {page.items.map((f) => (
            <File
              key={f.path}
              file={f}
              open={expanded.has(f.path)}
              setOpen={(open) => expand(f.path, open)}
              number={number}
              comparison={comparison}
              revision={revision}
              stale={load.stale}
              threads={threads.filter((t) => !t.outdated && t.path === f.path && t.line !== null)}
              renderThread={renderThread}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function File({
  file: f,
  open,
  setOpen,
  number,
  comparison,
  revision,
  stale,
  threads,
  renderThread,
}: {
  file: Page["items"][number];
  open: boolean;
  setOpen: (open: boolean) => void;
  number: number;
  comparison: Comparison;
  revision: number;
  /** Whether the list of files is being read again. */
  stale: boolean;
  threads: ForgeThread[];
  renderThread: (thread: ForgeThread) => ReactNode;
}) {
  const tools = useContext(PullTools);
  const { path } = f;
  const reviewed = tools?.reviewed.has(path) ?? false;
  const name = plainText(path);
  return (
    <li className="min-w-0">
      <div
        className={cx("flex min-w-0 items-center gap-1 bg-sheet pr-2", open && "sticky top-0 z-10")}
      >
        <button
          type="button"
          aria-label={name}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-row px-2 text-left text-small hover:bg-hover"
        >
          <ChevronRight
            aria-hidden
            className={cx("size-4 shrink-0 text-muted", open && "rotate-90")}
          />
          <span className={cx("min-w-0 truncate", reviewed && "text-muted")}>
            <PathText text={path} />
            {f.oldPath && (
              <span className="text-muted">
                {" from "}
                <PathText text={f.oldPath} />
              </span>
            )}
          </span>
          <span className="flex shrink-0 items-center gap-1.5 text-meta">
            <span className="text-muted">
              <Revealed controls text={f.change} />
            </span>
            {f.additions > 0 && <span className="text-diff-add-fg">+{f.additions}</span>}
            {f.deletions > 0 && <span className="text-diff-del-fg">−{f.deletions}</span>}
            {f.binary && <span className="text-muted">binary</span>}
          </span>
        </button>
        {tools && (
          <Checkbox
            aria-label={"Reviewed " + name}
            title="Reviewed. A new commit takes the tick away"
            checked={reviewed}
            onCheckedChange={(next) => {
              tools.setReviewed(path, next);
              if (next) setOpen(false);
            }}
          />
        )}
      </div>
      {open && (
        <FileDiff
          path={path}
          number={number}
          comparison={comparison}
          revision={revision}
          stale={stale}
          threads={threads}
          renderThread={renderThread}
        />
      )}
    </li>
  );
}

function FileDiff({
  path,
  number,
  comparison,
  revision,
  stale,
  threads,
  renderThread,
}: {
  path: string;
  number: number;
  comparison: Comparison;
  revision: number;
  stale: boolean;
  threads: ForgeThread[];
  renderThread: (thread: ForgeThread) => ReactNode;
}) {
  const tools = useContext(PullTools);
  const diff = useRead();
  const [file, setFile] = useState<Reply<"fileDiff">>();
  const readDiff = useEffectEvent(() =>
    diff.read(async (forge) => {
      const response = await forge.fileDiff({ number, comparison, path, refresh: true });
      return response.ok && response.value.diff.path !== path
        ? failed<Reply<"fileDiff">>("The returned diff is for a different file.")
        : response;
    }, setFile),
  );
  const readMissing = useEffectEvent(() => {
    if (!file) readDiff();
  });
  const stopReading = useEffectEvent(() => diff.cancel());
  useLayoutEffect(() => {
    readMissing();
    return () => stopReading();
  }, [revision]);
  const markViewed = useEffectEvent(() => tools?.viewed());
  useLayoutEffect(() => {
    if (file?.shown === true) markViewed();
  }, [file]);
  const clearTools = useEffectEvent(() => tools?.clear(path));
  useLayoutEffect(() => () => clearTools(), []);
  const waiting = tools?.waiting.filter((comment) => comment.path === path) ?? [];
  return (
    <section
      aria-label={"Changes in " + plainText(path)}
      className="@container mb-2 rounded-card border border-line"
    >
      {file && lineCountsText(file.added, file.removed) && (
        <p className="sr-only">{lineCountsText(file.added, file.removed)}</p>
      )}
      {diff.status}
      {file &&
        (file.shown === true ? (
          <DiffView
            onSelectLine={diff.stale || stale ? undefined : tools?.select}
            path={file.diff.path}
            hunks={file.diff.hunks ?? []}
            full
            annotations={(oldLine, newLine) => [
              ...threads
                .filter((t) => t.line === (t.side === "old" ? oldLine : newLine))
                .map((t) => <InView key={t.id}>{renderThread(t)}</InView>),
              ...waiting
                .filter((c) => c.line === (c.side === "old" ? oldLine : newLine))
                .map((c, i) => (
                  <InView key={"waiting:" + i}>
                    <WaitingComment body={c.body} />
                  </InView>
                )),
            ]}
          />
        ) : (
          <p className="px-3 py-2 text-small text-muted">
            {file.shown === "unavailable"
              ? "GitHub does not show this file's changes."
              : hiddenDiffText[file.shown]}
          </p>
        ))}
    </section>
  );
}

function InView({ children }: { children: ReactNode }) {
  return <div className="sticky left-0 w-[100cqw]">{children}</div>;
}

function WaitingComment({ body }: { body: string }) {
  return (
    <div className="m-2 rounded-card border border-line-strong border-l-appr-badge-fg bg-sheet px-3 py-2 font-ui text-ui text-primary whitespace-normal">
      <p className="text-small text-appr-badge-fg">Waits to be sent with your review</p>
      <Markdown text={body} reveal />
    </div>
  );
}
