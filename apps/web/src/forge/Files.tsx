import { PullTools } from "./PullActions";
import { failed } from "../sessions";
import type { ForgeThread } from "@whaleshark/protocol";
import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronRight } from "lucide-react";
import { DiffView } from "../diff";
import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import { hiddenDiffText, lineCountsText } from "../git/model";
import { createQueue, type Queue } from "../git/queue";
import { Markdown } from "../markdown";
import { useSavedSetting } from "../saved-settings";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { cx } from "../ui/classes";
import { ScrollRootContext, useScrollRoot } from "../ui/keep-in-place";
import { Revealed } from "../ui/Revealed";
import { SteadyPlace } from "../ui/SteadyPlace";
import { useNear } from "../ui/use-near";
import { useRead } from "./reads";
import type { Reply, Request } from "./source";

type Comparison = NonNullable<Request<"changedFiles">["comparison"]>;
type Page = Reply<"changedFiles">;

/** How many files that start open are read at the same time. */
export const filesReadAtOnce = 4;

/** About as high as the diff of the file, but not much more than a screen. */
const roomFor = (file: Page["items"][number]) =>
  `${Math.min(60, 4 + (file.additions + file.deletions) * 1.25)}rem`;

/** The element that scrolls `element`, or null when that is the window. */
function scrollerOf(element: HTMLElement) {
  for (let box = element.parentElement; box; box = box.parentElement)
    if (/auto|scroll/.test(getComputedStyle(box).overflowY)) return box;
  return null;
}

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
  const [start] = useSavedSetting("changes.start");
  const startsOpen = start === "open";
  const [queue] = useState(() => createQueue(filesReadAtOnce));
  /** The files the person opened or folded. */
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(new Map());
  function fold(path: string, open: boolean | undefined) {
    setFolds((previous) => {
      const next = new Map(previous);
      if (open === undefined) next.delete(path);
      else next.set(path, open);
      return next;
    });
  }
  const outer = useScrollRoot();
  const [scroller, setScroller] = useState(outer);
  const place = useCallback(
    (list: HTMLUListElement | null) => {
      if (list) setScroller(outer ?? scrollerOf(list));
    },
    [outer],
  );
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
  const ticked = page?.items.filter((f) => tools?.review(f).reviewed).length ?? 0;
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
        <ScrollRootContext value={scroller}>
          <ul ref={place} aria-label="Changed files" className="flex flex-col gap-1">
            {page.items.map((f) => (
              <File
                key={f.path}
                file={f}
                chosen={folds.get(f.path)}
                startsOpen={startsOpen}
                setOpen={(open) => fold(f.path, open)}
                queue={startsOpen ? queue : undefined}
                number={number}
                comparison={comparison}
                revision={revision}
                stale={load.stale}
                threads={threads.filter((t) => !t.outdated && t.path === f.path && t.line !== null)}
                renderThread={renderThread}
              />
            ))}
          </ul>
        </ScrollRootContext>
      )}
    </div>
  );
}

function File({
  file: f,
  chosen,
  startsOpen,
  setOpen,
  queue,
  number,
  comparison,
  revision,
  stale,
  threads,
  renderThread,
}: {
  file: Page["items"][number];
  /** Whether the person opened or folded the file, and otherwise nothing. */
  chosen: boolean | undefined;
  startsOpen: boolean;
  setOpen: (open: boolean | undefined) => void;
  queue: Queue | undefined;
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
  const { reviewed, since } = tools?.review(f) ?? { reviewed: false };
  const open = chosen ?? (startsOpen && !reviewed);
  const [from, setFrom] = useState<string>();
  const onlyNew = since && from === since;
  const name = plainText(path);
  return (
    <li
      className={cx("min-w-0", queue && "-m-1 p-1 [content-visibility:auto]")}
      style={
        queue && {
          containIntrinsicBlockSize: `auto ${open ? `calc(${roomFor(f)} + 2.75rem)` : "2.25rem"}`,
        }
      }
    >
      <div
        className={cx("flex min-w-0 items-center gap-1 bg-sheet pr-2", open && "sticky top-0 z-10")}
      >
        <button
          type="button"
          aria-label={name}
          aria-expanded={open}
          onClick={() => {
            setFrom(undefined);
            setOpen(!open);
          }}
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
            title="Reviewed"
            checked={reviewed}
            onCheckedChange={(next) => {
              setFrom(undefined);
              tools.setReviewed(f, next);
              if (next) setOpen(undefined);
            }}
          />
        )}
      </div>
      {since && !onlyNew && (
        <ChangedSince>
          <Button
            size="small"
            onClick={() => {
              setFrom(since);
              setOpen(true);
            }}
          >
            Only what is new
          </Button>
        </ChangedSince>
      )}
      {open && (
        <FileDiff
          key={onlyNew ? since : "whole"}
          since={onlyNew ? since : undefined}
          showWhole={() => setFrom(undefined)}
          path={path}
          room={roomFor(f)}
          queue={queue}
          unasked={!chosen}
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

function ChangedSince({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2 pb-2 pl-8 text-small">
      <span className="text-working">Changed since you looked</span>
      {children}
    </div>
  );
}

function FileDiff({
  showWhole,
  since,
  path,
  room,
  queue,
  unasked,
  number,
  comparison,
  revision,
  stale,
  threads,
  renderThread,
}: {
  showWhole: () => void;
  since?: string;
  path: string;
  /** The height kept for the diff while it is not read. */
  room: string;
  /** Where the reads of files that start open wait for each other. */
  queue: Queue | undefined;
  /** Whether nobody opened the file, which is then read only while it is near the view. */
  unasked: boolean;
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
  const { place, near } = useNear<HTMLDivElement>("continuous");
  const wanted = near || !unasked;
  const started = useRef(false);
  const readDiff = useEffectEvent(() => {
    started.current = false;
    diff.read(async (forge, active) => {
      const ask = async () => {
        if (!active()) return failed<Reply<"fileDiff">>("");
        started.current = true;
        return forge.fileDiff({
          number,
          comparison,
          path,
          ...(since && { since }),
          refresh: true,
        });
      };
      const response = await (queue ? queue.run(ask, new AbortController().signal) : ask());
      return response.ok && response.value.diff.path !== path
        ? failed<Reply<"fileDiff">>("The returned diff is for a different file.")
        : response;
    }, setFile);
  });
  const readMissing = useEffectEvent(() => {
    if (!file && wanted) readDiff();
  });
  const stopReading = useEffectEvent(() => diff.cancel());
  useLayoutEffect(() => {
    readMissing();
    return () => stopReading();
  }, [revision]);
  const follow = useEffectEvent(() => {
    if (!wanted && !started.current) diff.cancel();
    else if (wanted && !file && !diff.stale && !diff.pending()) readDiff();
  });
  useEffect(() => follow(), [wanted]);
  const incremental = since !== undefined && !file?.fallback;
  const markViewed = useEffectEvent(() => tools?.viewed());
  useLayoutEffect(() => {
    if (!incremental && file?.shown === true) markViewed();
  }, [file, incremental]);
  const clearTools = useEffectEvent(() => tools?.clear(path));
  useLayoutEffect(() => () => clearTools(), []);
  const waiting = tools?.waiting.filter((comment) => comment.path === path) ?? [];
  const body = (
    <>
      {since && (
        <ChangedSince>
          {incremental && (
            <Button size="small" onClick={showWhole}>
              Whole change
            </Button>
          )}
        </ChangedSince>
      )}
      <section
        aria-label={"Changes in " + plainText(path)}
        className="@container mb-2 rounded-card border border-line"
        style={{ minBlockSize: queue && !file && (diff.busy || !diff.stale) ? room : undefined }}
      >
        {file && lineCountsText(file.added, file.removed) && (
          <p className="sr-only">{lineCountsText(file.added, file.removed)}</p>
        )}
        {file ? diff.status : <div className="px-3 py-1 empty:hidden">{diff.status}</div>}
        {file?.fallback && (
          <p className="px-3 py-2 text-small text-muted">
            {file.fallback === "history"
              ? "Earlier commit no longer in this pull request. Showing the whole change."
              : "Cannot compare these commits. Showing the whole change."}
          </p>
        )}
        {file &&
          (file.shown === true ? (
            <DiffView
              onSelectLine={incremental || diff.stale || stale ? undefined : tools?.select}
              path={file.diff.path}
              hunks={file.diff.hunks ?? []}
              full
              annotations={
                incremental
                  ? undefined
                  : (oldLine, newLine) => [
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
                    ]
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
    </>
  );
  return (
    <SteadyPlace change={file} find={nextFile}>
      <div ref={place}>{body}</div>
    </SteadyPlace>
  );
}

/** The file after this one, when the start of this one is above the view. */
function nextFile(box: HTMLElement) {
  const item = box.closest("li");
  const scroller = item && scrollerOf(item);
  const next = item?.nextElementSibling;
  if (!next || !scroller) return null;
  const top = scroller.getBoundingClientRect().top;
  return item.getBoundingClientRect().top < top ? { scroller, keep: [next] } : null;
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
