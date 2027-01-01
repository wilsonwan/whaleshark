import { RelocateFolder } from "../projects";
import {
  Check,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns2,
  Eye,
  PanelLeft,
  Space,
  WrapText,
} from "lucide-react";
import {
  startTransition,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { lineCounts, type FileChange, type Hunk } from "../diff";
import { ReviewBase } from "./ReviewBase";
import {
  errorCode,
  type GitComparison,
  gitBranchReviewFeature,
  gitTurnChangesFeature,
  type GitTurnChanges,
  gitCommitsFeature,
  gitInitFeature,
} from "@whaleshark/protocol";
import { StartGit, insideRepository } from "../git";
import { gitStoreFor } from "../git/holder";
import { diffContent, diffRequest, fileLists, hiddenDiffText, type FileRow } from "../git/model";
import { PathText } from "../git/PathText";
import { createDiffBatcher, type DiffBatcher } from "../git/diff-batch";
import { createQueue } from "../git/queue";
import { plainText, splitPath } from "../git/paths";
import {
  useGitSource,
  type BaseFiles,
  type BranchCommits,
  type DiffRequest,
  type DiffSide,
  type GitDiff,
  type GitStatus,
  type GitStatusEntry,
} from "../git/source";
import { shownHunks } from "../requests/model";
import { useSavedSetting } from "../saved-settings";
import {
  dateTimeText,
  sinceText,
  hasFeature,
  useConnection,
  useMachineRows,
  agentRunning,
  type Outcome,
  type Session,
} from "../sessions";
import { pathInside, useSessionFolder } from "../timeline/session-folder";
import { useEarlier, useFeed } from "../timeline/use-feed";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { count } from "../ui/count";
import { IconButton } from "../ui/IconButton";
import { ScrollRootContext } from "../ui/keep-in-place";
import { Select } from "../ui/Select";
import { keepReading, SteadyPlace } from "../ui/SteadyPlace";
import { CommentBar } from "./CommentBar";
import { commentsOf, type Section, type SessionComments } from "./comments";
import { useEarlierEdits, withEarlier } from "./earlier-edits";
import { CurrentMatch, useFind, useFindFile } from "./Find";
import { Filling, useDrawn } from "./filling";
import { CommentedDiffs, useCommentLocations } from "./LineNotes";
import {
  changeRanges,
  holdsTurnStart,
  rangeLabels,
  recordedChanges,
  type ChangeRange,
} from "./model";
import { revealed, useReveal, type Reveal } from "./reveal";
import { seenFilesOf, stampOf, useMark, type SeenFiles } from "./seen";
import { fileAt, useHiddenFiles, type ChangesPlace, type WhitespaceChoice } from "./whitespace";

interface Shown {
  key: string;
  path: string;
  fullPath?: string;
  renamedFrom?: string;
  /** The path that comments on the file have. */
  commentPath?: string | null;
  side?: DiffSide;
  note?: string;
  added: number | null;
  removed: number | null;
  /** Names what the file shows. Absent while that is not known. */
  stamp?: (() => string) | null;
  failure?: ReactNode;
  body: ReactNode;
}

interface RecordedFile extends Shown {
  edits: readonly FileChange[];
}

interface Look {
  comparison?: GitComparison;
  resolveBase: (name?: string) => void;
  find: Pick<ReturnType<typeof useFind>, "search" | "match">;
  report: (message: string) => void;
  comments: SessionComments;
  filling: Filling;
  diffs: DiffBatcher;
  wrap: boolean;
  split: boolean;
  whitespace: WhitespaceChoice;
  /** Whether files start folded. One that was seen always does. */
  startFolded: boolean;
  range: string;
  seen: SeenFiles;
  /** Whether the person opened or closed the file, and otherwise nothing. */
  folds: ReadonlyMap<string, boolean>;
  fold: (key: string, open: boolean | undefined) => void;
}

const markKey = ({ range, comparison }: Pick<Look, "range" | "comparison">, key: string) =>
  `${range === "base" && comparison && comparison !== "auto" ? JSON.stringify(comparison) : range}\n${key}`;

function markView({ range, whitespace }: Look) {
  return (range === "uncommitted" || range === "base") && whitespace.ignored
    ? "no whitespace "
    : "all ";
}

function Counts({ added, removed }: { added: number | null; removed: number | null }) {
  return (
    <span className="ml-auto flex shrink-0 gap-2 font-code text-meta">
      {added ? <span className="text-diff-add-fg">+{count(added)}</span> : null}
      {removed ? <span className="text-diff-del-fg">−{count(removed)}</span> : null}
    </span>
  );
}

function FileName({ path }: { path: string }) {
  const { name, folder } = splitPath(path);
  return (
    <span className="flex min-w-0 items-baseline gap-1.5">
      <span className="shrink-0 font-medium">
        <PathText text={name} />
      </span>
      {folder ? (
        <span className="min-w-0 truncate text-meta text-muted">
          <PathText text={folder} />
        </span>
      ) : null}
    </span>
  );
}

function FileSection({
  file,
  look,
  element,
}: {
  file: Shown;
  look: Look;
  element: RefObject<HTMLElement | null>;
}) {
  const { seen } = look;
  const key = markKey(look, file.key);
  const view = markView(look);
  const mark = useMark(seen, key);
  const isSeen = !!mark?.verified && mark.stamp.startsWith(view);
  useLayoutEffect(() => {
    if (file.stamp === undefined) seen.unverified(key);
    else seen.verify(key, view, file.stamp);
  }, [file.stamp, seen, key, view, mark]);
  const open = look.folds.get(file.key) ?? !(isSeen || look.startFolded);
  const marked = useRef(false);
  useLayoutEffect(() => {
    if (marked.current) element.current?.scrollIntoView?.({ block: "nearest" });
    marked.current = false;
  }, [isSeen, element]);
  return (
    <section
      ref={element}
      id={sectionId(file.key)}
      data-path={file.fullPath ?? file.path}
      data-comment-path={file.commentPath ?? undefined}
      data-side={file.side}
      aria-label={plainText(file.path) + (file.note ? ", " + file.note : "")}
      className="min-w-0 [contain-intrinsic-block-size:auto_24rem] [content-visibility:auto]"
    >
      <div className="sticky top-0 z-10 flex h-8 items-center border-b border-line bg-sheet pr-2">
        <button
          type="button"
          aria-expanded={open}
          title={file.fullPath && plainText(file.fullPath)}
          onClick={() => look.fold(file.key, !open)}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 px-3 text-left text-small hover:bg-hover"
        >
          <ChevronRight
            aria-hidden
            className={cx("size-3 shrink-0 text-muted", open && "rotate-90")}
          />
          <FileName path={file.path} />
          {file.note ? (
            <span title={file.note} className="max-w-1/2 shrink-0 truncate text-meta text-muted">
              {file.note}
            </span>
          ) : null}
          <Counts added={file.added} removed={file.removed} />
        </button>
        {file.stamp ? (
          <IconButton
            label="Seen"
            tooltip={isSeen ? "Seen" : "Mark as seen"}
            icon={isSeen ? <Check /> : <Eye />}
            pressed={isSeen}
            onPressedChange={(pressed) => {
              marked.current = pressed;
              look.fold(file.key, undefined);
              if (pressed) seen.mark(key, view + file.stamp!());
              else seen.forget(key);
            }}
          />
        ) : null}
      </div>
      {file.failure}
      {open && file.renamedFrom && (
        <p className="px-3 py-1 text-small text-muted wrap-anywhere">
          <PathText text={file.renamedFrom} /> → <PathText text={file.path} />
        </p>
      )}
      {open ? (
        <CurrentMatch value={look.find.match?.key === file.key ? look.find.match : undefined}>
          {file.body}
        </CurrentMatch>
      ) : null}
    </section>
  );
}

function RecordedSection({ file, look }: { file: RecordedFile; look: Look }) {
  const { element, drawn } = useDrawn(look.filling, file.key);
  const [edits, setEdits] = useState(file.edits);
  if (edits.length !== file.edits.length || edits.some((edit, i) => edit !== file.edits[i]))
    setEdits(file.edits);
  const needed = drawn || !!look.find.search;
  const changes = useMemo(
    () =>
      needed
        ? edits.map((change) =>
            change.binary
              ? {
                  instead: (
                    <p className="px-3 py-1 text-small text-muted">A binary file changed.</p>
                  ),
                }
              : { hunks: shownHunks(change.hunks), linesOmitted: change.linesOmitted },
          )
        : undefined,
    [edits, needed],
  );
  useFindFile(look.find.search, file.key, file.path, changes);
  useCommentLocations(look.comments, file.commentPath ?? null, changes);
  const body =
    changes && (drawn || look.find.match?.key === file.key) ? (
      <CommentedDiffs
        path={file.commentPath ?? null}
        file={file.key}
        changes={changes}
        comments={look.comments}
        wrap={look.wrap}
        split={look.split}
      />
    ) : (
      <Status>Reading the diff…</Status>
    );
  return <FileSection file={{ ...file, body }} look={look} element={element} />;
}

/** The list of files, which is what scrolls. */
function Scroller({ children, position }: { children: ReactNode; position?: RefObject<number> }) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (root && position) root.scrollTop = position.current;
  }, [root, position]);
  return (
    <div
      onScroll={(event) => {
        if (position) position.current = event.currentTarget.scrollTop;
      }}
      ref={setRoot}
      className="min-h-0 min-w-0 flex-1 overflow-y-auto"
    >
      <ScrollRootContext value={root}>{root && children}</ScrollRootContext>
    </div>
  );
}

const sectionId = (key: string) => "changes-" + encodeURIComponent(key);

function ListedFile({ file, look }: { file: Shown; look: Look }) {
  const mark = useMark(look.seen, markKey(look, file.key));
  const isSeen = mark?.verified && mark.stamp.startsWith(markView(look));
  return (
    <button
      type="button"
      title={plainText(file.fullPath ?? file.path)}
      onClick={() =>
        document.getElementById(sectionId(file.key))?.scrollIntoView({ block: "start" })
      }
      className={cx(
        "flex h-7 shrink-0 items-center gap-1 px-3 text-left text-small hover:bg-hover",
        isSeen && "text-muted",
      )}
    >
      <span className="min-w-0 truncate">
        <PathText text={splitPath(file.path).name} />
      </span>
      {file.note ? (
        <span title={file.note} className="max-w-1/2 shrink-0 truncate text-meta text-muted">
          {file.note}
        </span>
      ) : null}
      {isSeen ? <Check role="img" aria-label="Seen" className="ml-auto size-3 shrink-0" /> : null}
    </button>
  );
}

function FileList({ files, look }: { files: readonly Shown[]; look: Look }) {
  return (
    <nav
      aria-label="Changed files"
      className="flex w-44 shrink-0 flex-col overflow-y-auto border-r border-line py-1"
    >
      {files.map((file) => (
        <ListedFile key={file.key} file={file} look={look} />
      ))}
    </nav>
  );
}

function Status({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="px-3 py-2 text-muted">
      {children}
    </p>
  );
}

function Failure({ text, retry }: { text: string; retry: (() => void) | undefined }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2 px-3 py-2">
      <p className="text-error">{text}</p>
      <Button disabled={!retry} onClick={retry}>
        Try again
      </Button>
    </div>
  );
}

type GitLook = Look & { commentPath: ((path: string) => string) | null };
type DiffLook = Pick<Look, "wrap" | "split" | "comments" | "whitespace"> & {
  commentPath: string | null;
  section?: Section;
};

function recordedCommentPath(path: string, folder: string | null) {
  if (!folder) return null;
  const posix = folder.startsWith("/");
  const separator = posix ? "/" : "\\";
  const file = posix ? path : path.replaceAll("/", separator);
  const absolute = posix ? file.startsWith("/") : /^(?:[a-z]:\\|\\\\)/i.test(file);
  const full = absolute ? file : folder + separator + file;
  const root = posix ? "" : (full.match(/^(?:[a-z]:|\\\\[^\\]+\\[^\\]+)/i)?.[0] ?? "");
  const parts: string[] = [];
  for (const part of full.slice(root.length).split(separator)) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return pathInside(root + separator + parts.join(separator), folder);
}

function shownFromChanges(
  path: string,
  changes: readonly FileChange[],
  folder: string | null,
): RecordedFile {
  const { added, removed } = lineCounts(changes.flatMap((change) => change.hunks ?? []));
  const shown = pathInside(path, folder);
  return {
    key: path,
    edits: changes,
    path: shown,
    commentPath: recordedCommentPath(path, folder),
    fullPath: shown === path ? undefined : path,
    note: changes.length > 1 ? `${count(changes.length)} edits` : undefined,
    added,
    removed,
    stamp: () =>
      changes
        .map((one) => one.change + (one.binary ? "" : stampOf(one.hunks, one.linesOmitted)))
        .join(","),
    body: null,
  };
}

interface Arranged {
  setKeys: (keys: readonly string[]) => void;
}

function Files({
  files,
  look,
  list,
  before,
  after,
}: {
  files: readonly RecordedFile[];
  look: Look;
  list: boolean;
  before?: ReactNode;
  after?: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1">
      {list && files.length > 0 ? <FileList files={files} look={look} /> : null}
      <Scroller>
        {before}
        {files.map((file) => (
          <RecordedSection key={file.key} file={file} look={look} />
        ))}
        {after}
      </Scroller>
    </div>
  );
}

function Recorded({
  selection,
  session,
  range,
  look,
  list,
  arranged,
  showUncommitted,
}: {
  session: Session;
  selection?: { start: number; end?: number };
  range: "session" | "turn";
  look: Look;
  list: boolean;
  arranged: Arranged;
  showUncommitted: () => void;
}) {
  const { view, feed, loadOlder, loadAll } = useFeed(session.id);
  const folder = useSessionFolder(session);
  const { timeline, loadingOlder } = view;
  const { edits, retry: retryEdits } = useEarlierEdits(session.id, feed, view, range === "session");
  const wanted =
    range === "session"
      ? edits.kind === "unsupported"
      : selection
        ? timeline.hasOlder
        : !holdsTurnStart(timeline.items);
  const load = range === "session" || selection ? loadAll : loadOlder;
  const { failed, retry } = useEarlier(timeline, loadingOlder, wanted, load);
  const earlier = edits.kind === "read" ? edits : undefined;
  const start = selection?.start;
  const end = selection?.end;
  const recorded = useMemo(
    () =>
      recordedChanges(
        start !== undefined
          ? timeline.items.filter(
              (item) => item.seq >= start && (end === undefined || item.seq < end),
            )
          : earlier?.items.length
            ? withEarlier(earlier.items, timeline.versions)
            : timeline.items,
        start !== undefined ? "session" : range,
        (path) => recordedCommentPath(path, folder) ?? path,
      ),
    [earlier, timeline, range, folder, start, end],
  );
  const { setKeys } = arranged;
  useEffect(() => setKeys(recorded.files.map((file) => file.path)), [recorded, setKeys]);
  if (failed || edits.kind === "failed")
    return (
      <Failure
        text="Could not read the earlier conversation."
        retry={failed ? retry : retryEdits}
      />
    );
  if (!timeline.loaded || edits.kind === "reading" || (wanted && timeline.hasOlder))
    return <Status>Reading changes…</Status>;
  const files = recorded.files.map((file) => shownFromChanges(file.path, file.changes, folder));
  if (selection && !files.length) return null;
  const commands =
    recorded.commandsRan || earlier?.commandsRan ? (
      <p className="px-3 py-1.5 text-small text-muted">
        Files changed by commands are not listed here.{" "}
        <button type="button" className="text-accent hover:underline" onClick={showUncommitted}>
          See Not committed
        </button>
      </p>
    ) : null;
  const omitted = recorded.omitted ? (
    <p className="px-3 py-1.5 text-small text-muted">
      {count(recorded.omitted)} more {recorded.omitted === 1 ? "change" : "changes"} not shown
    </p>
  ) : null;
  if (files.length === 0)
    return (
      <>
        <p className="px-3 py-2 text-muted">
          {range === "turn" ? "No edits in the last turn" : "No changes yet"}
        </p>
        {commands}
      </>
    );
  return <Files files={files} look={look} list={list} before={commands} after={omitted} />;
}

type DiffRead =
  | { kind: "reading" }
  | { kind: "failed"; message: string; result?: GitDiff; attempt: number }
  | { kind: "gone" }
  | { kind: "read"; result: GitDiff };

const diffReadsAtOnce = 8;
const diffFilesPerRequest = 16;
const noHunks: readonly Hunk[] = [];

const isFromConnection = (outcome: Outcome<unknown>) => !outcome.ok && !outcome.failure.code;

const sameDiff = (a: DiffRead, b: DiffRead) =>
  a.kind === "read" && b.kind === "read" && JSON.stringify(a.result) === JSON.stringify(b.result);

function useDiff(
  session: string,
  request: DiffRequest,
  asOf: object | null,
  diffs: DiffBatcher,
  { seen, drawn }: { seen: boolean; drawn: boolean },
) {
  const [read, setRead] = useState<{ key: string; asOf: object; value: DiffRead }>();
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify(request);
  const inView = useRef(seen);
  useEffect(() => {
    inView.current = seen;
  }, [seen]);
  useEffect(() => {
    if (!drawn || asOf === null) return;
    let live = true;
    const gone = new AbortController();
    void diffs.read(session, JSON.parse(key) as DiffRequest, gone.signal).then((outcome) => {
      if (!live) return;
      const value: DiffRead = outcome.ok
        ? { kind: "read", result: outcome.value }
        : outcome.failure.code === errorCode.notFound
          ? { kind: "gone" }
          : { kind: "failed", message: outcome.failure.message, attempt };
      const show = () =>
        setRead((before) => {
          if (before?.key === key) {
            if (sameDiff(before.value, value)) return { ...before, asOf };
            if (value.kind === "failed" && isFromConnection(outcome) && "result" in before.value)
              return { key, asOf, value: { ...value, result: before.value.result } };
          }
          return { key, asOf, value };
        });
      if (inView.current) show();
      else startTransition(show);
    });
    return () => {
      live = false;
      gone.abort();
    };
  }, [session, key, attempt, asOf, diffs, drawn]);
  const current = read?.key === key;
  return {
    read: current ? read.value : ({ kind: "reading" } as const),
    fresh: current && read.asOf === asOf && read.value.kind === "read",
    /** What stays in place until the diff is read in another way. */
    former: !current && read && "result" in read.value ? read.value.result : undefined,
    retry:
      read?.value.kind === "failed" && read.value.attempt === attempt
        ? () => setAttempt(attempt + 1)
        : undefined,
  };
}

function LinesOfFile({
  path,
  hunks,
  linesOmitted,
  look,
}: {
  path: string;
  hunks: readonly Hunk[];
  linesOmitted: number | undefined;
  look: DiffLook;
}) {
  const changes = useMemo(() => [{ hunks, linesOmitted }], [hunks, linesOmitted]);
  return (
    <CommentedDiffs
      path={look.commentPath}
      file={plainText(path)}
      section={look.section}
      changes={changes}
      comments={look.comments}
      wrap={look.wrap}
      split={look.split}
    />
  );
}

const noChange = <p className="px-3 py-1 text-small text-muted">No changes here now.</p>;
const onlyWhitespace = (
  <p className="px-3 py-1 text-small text-muted">Only the whitespace of this file changed.</p>
);

function contentOf(
  result: GitDiff,
  path: string,
  look: DiffLook,
): Pick<Shown, "added" | "removed" | "stamp" | "body"> {
  const content = diffContent(result);
  const mode = content.mode ? (
    <p className="px-3 py-1 text-small text-muted">{content.mode}</p>
  ) : null;
  const suffix = content.mode ? " " + content.mode : "";
  switch (content.kind) {
    case "mode":
      return { added: null, removed: null, stamp: () => content.mode, body: mode };
    case "lines":
      return {
        added: content.added,
        removed: content.removed,
        stamp: () => stampOf(content.hunks, content.linesOmitted) + suffix,
        body: (
          <>
            {mode}
            <LinesOfFile
              path={path}
              hunks={content.hunks}
              linesOmitted={content.linesOmitted}
              look={look}
            />
          </>
        ),
      };
    case "hidden":
      return {
        added: content.added,
        removed: content.removed,
        body: (
          <>
            {mode}
            <p className="px-3 py-1 text-small text-muted">{hiddenDiffText[content.reason]}</p>
          </>
        ),
      };
    case "empty":
      return {
        added: null,
        removed: null,
        stamp: () => content.change,
        body: (
          <p className="px-3 py-1 text-small text-muted">
            {content.change === "added" ? "An empty file is added." : "An empty file is deleted."}
          </p>
        ),
      };
    case "renamed":
      return {
        added: null,
        removed: null,
        stamp: () => "renamed " + content.oldPath + suffix,
        body: (
          <>
            {mode}
            <p className="px-3 py-1 text-small text-muted">
              Renamed from <PathText text={content.oldPath} />, with no changes to its lines
              {look.whitespace.ignored ? " other than whitespace" : ""}.
            </p>
          </>
        ),
      };
    case "no-change":
      return {
        added: null,
        removed: null,
        body: look.whitespace.ignored ? onlyWhitespace : noChange,
      };
  }
}

function RowSection({
  session,
  row,
  freshStatus,
  look,
}: {
  session: string;
  row: FileRow;
  freshStatus: GitStatus | null;
  look: GitLook;
}) {
  const staged = row.list === "staged";
  const request: DiffRequest = {
    ...diffRequest(row),
    ...(look.whitespace.ignored ? { ignoreWhitespace: true } : {}),
  };
  return (
    <DiffSection
      session={session}
      request={request}
      asOf={freshStatus}
      sectionKey={row.key}
      note={staged ? "Staged" : row.entry.kind === "untracked" ? "New" : undefined}
      look={look}
    />
  );
}

function DiffSection({
  session,
  request,
  asOf,
  sectionKey,
  counted,
  note,
  look,
}: {
  session: string;
  request: DiffRequest;
  asOf: object | null;
  sectionKey: string;
  counted?: (path: string, diff: GitDiff | undefined) => void;
  note?: string;
  look: GitLook;
}) {
  const { filling } = look;
  const { element, seen, drawn } = useDrawn(filling, sectionKey);
  const { read, fresh, former, retry } = useDiff(session, request, asOf, look.diffs, {
    seen,
    drawn: drawn || !!look.find.search,
  });
  const changes = useMemo(() => {
    if (read.kind === "reading") return undefined;
    if (read.kind === "gone") return [];
    if (!read.result || read.result.shown === "too-large") return null;
    return [read.result.diff];
  }, [read]);
  useFindFile(look.find.search, sectionKey, request.path, changes);
  const busy = drawn && read.kind === "reading";
  useEffect(() => {
    if (!busy) return;
    filling.start(sectionKey);
    return () => filling.done(sectionKey);
  }, [filling, sectionKey, busy]);
  const section =
    request.side === "staged" || request.side === "unstaged" ? request.side : undefined;
  const hunks = changes?.[0] && (changes[0].hunks ?? noHunks);
  const commentPath = look.commentPath?.(request.path) ?? null;
  const canCheck = fresh && (!look.whitespace.ignored || !!hunks?.length);
  useCommentLocations(look.comments, section ? null : commentPath, canCheck ? changes : undefined);
  useLayoutEffect(() => {
    if (commentPath && section && hunks)
      return look.comments.showSection(commentPath, section, hunks, canCheck);
  }, [look.comments, commentPath, section, hunks, canCheck]);
  const latest = read.kind === "read" ? read.result : undefined;
  useEffect(() => {
    if (!counted || !latest) return;
    counted(sectionKey, latest);
    return () => counted(sectionKey, undefined);
  }, [latest, counted, sectionKey]);
  const result = "result" in read ? read.result : former;
  const shown = result ? contentOf(result, request.path, { ...look, section, commentPath }) : null;
  const file: Shown = {
    key: sectionKey,
    path: request.path,
    renamedFrom: request.side === "base" || request.side === "commit" ? request.oldPath : undefined,
    commentPath,
    side: request.side,
    note,
    added: shown?.added ?? null,
    removed: shown?.removed ?? null,
    stamp: read.kind === "read" ? (shown?.stamp ?? null) : undefined,
    failure: read.kind === "failed" && <Failure text={read.message} retry={retry} />,
    body:
      read.kind === "reading" && !former ? (
        <Status>Reading the diff…</Status>
      ) : (
        (shown?.body ?? (read.kind === "gone" ? noChange : null))
      ),
  };
  return (
    <SteadyPlace change={result} find={readSection}>
      <FileSection file={file} look={look} element={element} />
    </SteadyPlace>
  );
}

const readSection = (box: HTMLElement, earlier: unknown) =>
  keepReading(box, box, box.parentElement, earlier === undefined);

function useFolderStatus(session: Session, branch: string | undefined) {
  const source = useGitSource();
  const store = gitStoreFor(source, session.id, session.project, branch);
  const readStatus = () => store.getSnapshot().status;
  const status = useSyncExternalStore(store.subscribe, readStatus, readStatus);
  const running = agentRunning(session);
  useEffect(() => store.attach({ showsMessage: false }), [store]);
  useEffect(() => store.observeSession(running), [store, running]);
  const last =
    status.kind === "shown" ? status.status : status.kind === "failed" ? status.lastShown : null;
  const [known] = useState(last);
  const freshStatus = status.kind === "shown" && last === known ? null : last;
  const isRead = status.kind === "failed" || freshStatus !== null;
  return { store, status, last, freshStatus, isRead };
}

function gitCommentPath(last: GitStatus | null) {
  if (!last?.repository) return null;
  const { root } = last.repository;
  const separator = root.startsWith("/") ? "/" : "\\";
  const prefix = root.endsWith(separator) ? root : root + separator;
  return (path: string) => pathInside(prefix + path.replaceAll("/", separator), last.folder);
}

function GitChanges({
  branch,
  selected,
  select,
  showUncommitted,
  ...comparison
}: ComparisonProps<Look> & {
  branch?: string;
  selected?: BranchCommit;
  select: (item?: BranchCommit) => void;
  showUncommitted: () => void;
}) {
  const { session, look } = comparison;
  const { store, status, last, freshStatus, isRead } = useFolderStatus(session, branch);
  const commentPath = useMemo(() => gitCommentPath(last), [last]);
  const offersInit = hasFeature(useConnection(), gitInitFeature);
  const plain = last?.repository === null && !last.gitDirectory;
  const { setKeys } = comparison.arranged;
  useEffect(() => {
    if (!last?.repository) setKeys([]);
  }, [last, setKeys]);
  const wasPlain = useRef(false);
  useEffect(() => {
    if (wasPlain.current && last?.repository) showUncommitted();
    wasPlain.current = plain;
  }, [plain, last, showUncommitted]);
  if (status.kind === "failed" && last && !last.repository)
    return <Failure text={status.failure.message} retry={store.refresh} />;
  if (last?.gitDirectory)
    return (
      <p className="px-3 py-2 text-muted">
        This is Git’s own folder. Choose the folder that contains your project files.
      </p>
    );
  if (plain)
    return (
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-muted">
        <p>This folder is not a Git repository.</p>
        {offersInit && <StartGit target={{ session: session.id }} reload={store.refresh} />}
      </div>
    );
  const props = { ...comparison, look: { ...look, commentPath } };
  const read = isRead ? freshStatus : undefined;
  const note = last?.repository && last.folder !== last.repository.root && (
    <p className="px-3 py-2 text-muted">{insideRepository}</p>
  );
  const unborn = look.comparison && last?.repository?.head === null;
  if (look.range === "base" && !unborn)
    return (
      <>
        {note}
        <ComparedFiles {...props} status={read} />
      </>
    );
  if (look.range === "commits")
    return (
      <>
        {note}
        <Commits {...props} selected={selected} select={select} status={read} />
      </>
    );
  if (status.kind === "failed" && !last)
    return (
      <>
        <Failure text={status.failure.message} retry={store.retry} />
        <RelocateFolder
          project={session.project}
          missing={status.failure.code === "not_found" && !session.worktree}
          refresh={store.retry}
          report={look.report}
        />
      </>
    );
  if (!last?.repository) return <Status>Reading changes…</Status>;
  return (
    <>
      {note}
      {unborn && look.range === "base" && (
        <Status>No commits yet. Showing uncommitted changes.</Status>
      )}
      <Uncommitted
        key={JSON.stringify([session.id, last.repository.root])}
        failure={status.kind === "failed" ? status.failure.message : undefined}
        {...props}
        first={last}
        repository={last.repository}
        refreshing={status.kind === "shown" && !!status.refreshing}
        freshStatus={freshStatus}
        refresh={store.refresh}
      />
    </>
  );
}

function statusKey(entry: GitStatusEntry) {
  const group = entry.kind === "changed" && entry.staged ? "staged" : entry.kind;
  return `${group}:${entry.path}`;
}

function Uncommitted({
  session,
  look,
  list,
  arranged,
  repository,
  first,
  refresh,
  refreshing,
  freshStatus,
  failure,
}: ComparisonProps & {
  repository: NonNullable<GitStatus["repository"]>;
  first: GitStatus;
  refresh: () => void;
  refreshing: boolean;
  freshStatus: GitStatus | null;
  failure?: string;
}) {
  const source = useGitSource();
  const initial = useMemo(
    () => ({ first, repository, next: first.next, depth: 1 }),
    [first, repository],
  );
  const [loaded, setLoaded] = useState<typeof initial>();
  const page = loaded ?? initial;
  const [wanted, setWanted] = useState(1);
  const [pageFailure, setPageFailure] = useState<string>();
  const busy = page.first !== first || page.depth < wanted;
  useEffect(() => {
    if (!busy) return;
    let live = true;
    const read = async () => {
      let current = page.first === first ? page : initial;
      const entries = new Map(current.repository.entries.map((entry) => [statusKey(entry), entry]));
      while (current.next && current.depth < wanted) {
        const result = await source.status(session.id, current.next);
        if (!live) return;
        if (!result.ok) {
          setPageFailure(result.failure.message);
          return;
        }
        const next = result.value.repository;
        if (!next || next.root !== repository.root || next.head !== repository.head) {
          refresh();
          return;
        }
        for (const entry of next.entries) entries.set(statusKey(entry), entry);
        current = { first, repository: next, next: result.value.next, depth: current.depth + 1 };
      }
      setPageFailure(undefined);
      setWanted(current.depth);
      setLoaded(
        current.depth === 1
          ? undefined
          : { ...current, repository: { ...current.repository, entries: [...entries.values()] } },
      );
    };
    void read();
    return () => {
      live = false;
    };
  }, [busy, page, initial, first, repository, wanted, source, session.id, refresh]);
  const listed = page.repository;
  const problem = failure ?? pageFailure;
  const warning = problem && <Failure text={problem} retry={refresh} />;
  const rows = useMemo(() => {
    const lists = fileLists(listed);
    return [...lists.conflicts, ...lists.staged, ...lists.changes];
  }, [listed]);
  const complete =
    freshStatus === page.first &&
    !refreshing &&
    !problem &&
    !busy &&
    !page.next &&
    listed.complete &&
    !listed.truncated &&
    listed.unlisted === 0;
  const { comments, commentPath } = look;
  useLayoutEffect(() => {
    if (!complete || !commentPath) return;
    const paths = new Map<string, Set<Section>>();
    for (const row of rows) {
      const path = commentPath(row.path);
      const sections = paths.get(path) ?? new Set<Section>();
      sections.add(row.list === "staged" ? "staged" : "unstaged");
      paths.set(path, sections);
    }
    return comments.showWorkingTree(paths);
  }, [complete, rows, comments, commentPath]);
  const { files, allHidden, line } = useHiddenFiles(
    rows,
    (row) => ({
      path: row.path,
      commentPath: look.commentPath?.(row.path) ?? null,
      side: diffRequest(row).side,
    }),
    {
      session: session.id,
      sides: bothSides,
      asOf: freshStatus,
      choice: look.whitespace,
    },
  );
  const { setKeys } = arranged;
  useKeys(files, (row) => row.key, setKeys);
  if (rows.length === 0)
    return warning || <p className="px-3 py-2 text-muted">No changes to commit</p>;
  const shown: Shown[] = files.map((row) => ({
    key: row.key,
    path: row.path,
    note: row.list === "staged" ? "Staged" : undefined,
    added: null,
    removed: null,
    body: null,
  }));
  return (
    <>
      {warning}
      <div className="flex min-h-0 flex-1">
        {list && !allHidden ? <FileList files={shown} look={look} /> : null}
        <Scroller>
          {line}
          {files.map((row) => (
            <RowSection
              key={row.key}
              session={session.id}
              row={row}
              freshStatus={freshStatus}
              look={look}
            />
          ))}
          {page.next ? (
            <Button disabled={busy || !!failure} onClick={() => setWanted(page.depth + 1)}>
              Show more
            </Button>
          ) : (
            (listed.truncated || !listed.complete || listed.unlisted > 0) && (
              <p className="px-3 py-2 text-muted">More changes are not listed here.</p>
            )
          )}
        </Scroller>
      </div>
    </>
  );
}

const bothSides = ["staged", "unstaged"] as const;

function useKeys<File>(
  files: readonly File[],
  keyOf: (file: File) => string,
  setKeys: Arranged["setKeys"],
) {
  const joined = JSON.stringify(files.map(keyOf));
  useEffect(() => setKeys(JSON.parse(joined) as string[]), [joined, setKeys]);
}

type BaseRead =
  | { kind: "reading" }
  | { kind: "failed"; message: string; missing: boolean }
  | { kind: "read"; files: BaseFiles };

interface ComparisonProps<L = GitLook> {
  session: Session;
  look: L;
  list: boolean;
  arranged: Arranged;
}

function TurnFile({ file, look, result }: { file: Shown; look: Look; result?: GitDiff }) {
  const { element, drawn } = useDrawn(look.filling, file.key);
  const changes = useMemo(
    () => (!result ? undefined : result.shown === "too-large" ? null : [result.diff]),
    [result],
  );
  useFindFile(look.find.search, file.key, file.path, changes);
  const shown = result
    ? contentOf(result, file.path, { ...look, commentPath: file.commentPath ?? null })
    : undefined;
  return (
    <FileSection
      file={{
        ...file,
        ...shown,
        body: drawn || look.find.match?.key === file.key ? shown?.body : null,
      }}
      look={look}
      element={element}
    />
  );
}

function TurnFiles({
  session,
  look,
  list,
  arranged,
  review,
  turn,
  retry,
}: ComparisonProps<Look> & { review: GitTurnChanges; turn: number; retry: () => void }) {
  const source = useGitSource();
  const [reads, setReads] = useState(() => new Map<string, Outcome<GitDiff>>());
  const [listed] = useState(review.files);
  const [status, setStatus] = useState<GitStatus | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const queue = createQueue(diffReadsAtOnce);
    void source.status(session.id).then((outcome) => {
      if (!controller.signal.aborted && outcome.ok) setStatus(outcome.value);
    });
    for (const { path } of listed) {
      void queue
        .run(() => source.turnDiff!(session.id, turn, path), controller.signal)
        .then((outcome) => {
          if (!controller.signal.aborted) setReads((old) => new Map(old).set(path, outcome));
        });
    }
    return () => controller.abort();
  }, [source, session.id, listed, turn]);
  const commentPath = gitCommentPath(status);
  const files: Shown[] = listed.map(({ path, change, uncertain }) => {
    const read = reads.get(path);
    return {
      key: turn + "/" + path,
      path,
      note: change + (uncertain ? " · Uncertain origin" : ""),
      commentPath: commentPath?.(path) ?? null,
      added: read?.ok ? read.value.added : null,
      removed: read?.ok ? read.value.removed : null,
      body: null,
      failure: read && !read.ok ? <Failure text={read.failure.message} retry={retry} /> : undefined,
    };
  });
  useKeys(files, (file) => file.key, arranged.setKeys);
  const added = files.reduce((n, f) => n + (f.added ?? 0), 0);
  const removed = files.reduce((n, f) => n + (f.removed ?? 0), 0);
  return (
    <>
      <div className="px-3 py-1.5 text-small text-muted">
        {files.length > 0 && (
          <p>
            {files.length} {files.length === 1 ? "file" : "files"} · +{count(added)} −
            {count(removed)}
            {reads.size < files.length
              ? " · Reading changes…"
              : files.some((file) => file.added === null || file.removed === null)
                ? " · Known lines only"
                : ""}
          </p>
        )}
        {review.files.some((f) => f.uncertain) && (
          <p>Someone else may have changed files marked uncertain during this turn.</p>
        )}
        {review.incomplete && (
          <p>
            Incomplete comparison. Some incoming changes could not be separated from local work.
          </p>
        )}
        {review.more && <p>More files changed than are shown.</p>}
        {!files.length && !review.incomplete && <p>No files changed during this turn.</p>}
      </div>
      <div className="flex min-h-0 flex-1">
        {list && files.length > 0 && <FileList files={files} look={look} />}
        <Scroller>
          {files.map((file) => {
            const read = reads.get(file.path);
            return (
              <TurnFile
                key={file.key}
                file={file}
                look={look}
                result={read?.ok ? read.value : undefined}
              />
            );
          })}
        </Scroller>
      </div>
    </>
  );
}

function TurnChanges({
  choose,
  showUncommitted,
  ...props
}: ComparisonProps<Look> & { choose: boolean; showUncommitted: () => void }) {
  const { session } = props;
  const source = useGitSource();
  const [requested, select] = useState<number>();
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<Outcome<GitTurnChanges>>();
  const [choices, setChoices] = useState<GitTurnChanges["turns"]>([]);
  const retry = () => {
    setAnswer(undefined);
    setAttempt((n) => n + 1);
  };
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const outcome = await source.turnChanges!(session.id, requested);
      if (!live) return;
      setAnswer(outcome);
      if (!outcome.ok) return;
      setChoices(outcome.value.turns);
      if (choose && requested === undefined && outcome.value.selected !== null)
        select(outcome.value.selected);
      if (outcome.value.state === "pending") timer = setTimeout(() => void load(), 1000);
    };
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [session.id, session.lastActivity, session.state, source, attempt, requested, choose]);
  const review = answer?.ok ? answer.value : undefined;
  const selected = review?.selected ?? null;
  const end = choices.findIndex((t) => t.turn === selected) - 1;
  return (
    <>
      {choose && choices.length > 0 && (
        <div className="px-3 py-1">
          <Select
            aria-label="Turn"
            items={choices.map((t) => ({
              value: String(t.turn),
              label: "Turn " + t.number + " · " + dateTimeText(t.at),
            }))}
            value={String(requested ?? selected ?? "")}
            onValueChange={(next) => {
              if (Number(next) === requested) return;
              select(Number(next));
              setAnswer(undefined);
            }}
          />
        </div>
      )}
      {answer && !answer.ok ? (
        <Failure text={answer.failure.message} retry={retry} />
      ) : !review ? (
        <Status>Reading changes…</Status>
      ) : review.state === "pending" ? (
        <Status>Recording the files for this turn…</Status>
      ) : review.state === "unavailable" || selected === null ? (
        <>
          <p className="px-3 py-2 text-muted">
            This comparison was not saved or is no longer available.
          </p>
          {selected !== null && (
            <>
              <p className="px-3 text-muted">Reported edits only (incomplete)</p>
              <Recorded
                {...props}
                range="turn"
                selection={{ start: selected, end: choices[end]?.turn }}
                showUncommitted={showUncommitted}
              />
            </>
          )}
        </>
      ) : (
        <TurnFiles
          key={selected}
          {...props}
          look={{ ...props.look, range: "turn" }}
          review={review}
          turn={selected}
          retry={retry}
        />
      )}
    </>
  );
}

function ComparedFiles({
  session,
  look,
  list,
  arranged,
  commit,
  status,
}: ComparisonProps & { commit?: string; status?: GitStatus | null }) {
  const source = useGitSource();
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<{ key: string; value: BaseRead }>();
  const { comparison, resolveBase } = look;
  const key = JSON.stringify([session.id, attempt, commit, comparison]);
  useEffect(() => {
    if (status === undefined && !commit) return;
    let live = true;
    const reading = comparison
      ? source.baseFiles(
          session.id,
          commit,
          commit ? undefined : comparison,
          commit ? true : undefined,
        )
      : source.baseFiles(session.id, commit);
    void reading.then((outcome) => {
      if (!live) return;
      if (!commit && comparison && outcome.ok) resolveBase(outcome.value.base ?? undefined);
      const value: BaseRead = outcome.ok
        ? { kind: "read", files: outcome.value }
        : {
            kind: "failed",
            message: outcome.failure.message,
            missing: outcome.failure.code === "not_found",
          };
      setRead((before) =>
        before?.key === key && before.value.kind === "read" && isFromConnection(outcome)
          ? before
          : { key, value },
      );
    });
    return () => {
      live = false;
    };
  }, [source, session.id, key, status, commit, comparison, resolveBase]);
  const value: BaseRead = read?.key === key ? read.value : { kind: "reading" };
  const listed = value.kind === "read" ? value.files.files : undefined;
  const [counts, setCounts] = useState(new Map<string, Pick<GitDiff, "added" | "removed">>());
  const counted = useCallback((path: string, diff: GitDiff | undefined) => {
    setCounts((before) => {
      const next = new Map(before);
      if (diff) next.set(path, { added: diff.added, removed: diff.removed });
      else next.delete(path);
      return next;
    });
  }, []);
  const side = commit ? "commit" : "base";
  const { files, allHidden, line } = useHiddenFiles(
    listed ?? [],
    ({ path }) => ({ path, commentPath: look.commentPath?.(path) ?? null, side }),
    {
      session: session.id,
      sides: [side],
      comparison: commit ? undefined : comparison,
      commit,
      asOf: value.kind === "read" ? value.files : null,
      choice: look.whitespace,
    },
  );
  const { setKeys } = arranged;
  useKeys(files, (file) => file.path, setKeys);
  if (value.kind === "reading") return <Status>Reading changes…</Status>;
  if (value.kind === "failed")
    return (
      <>
        <Failure text={value.message} retry={() => setAttempt((n) => n + 1)} />
        <RelocateFolder
          project={session.project}
          missing={value.missing && !session.worktree}
          refresh={() => setAttempt((n) => n + 1)}
          report={look.report}
        />
      </>
    );
  const { base, more, details } = value.files;
  const heading = details ? (
    <div className="space-y-1 px-3 py-2">
      <p className="whitespace-pre-wrap wrap-anywhere">{details.message}</p>
      <p className="text-small text-muted wrap-anywhere">
        {details.author} · {dateTimeText(details.authoredAt)}
      </p>
    </div>
  ) : null;
  const fallback = base === "HEAD" && comparison === "auto";
  const invitation = fallback && (
    <Status>Showing open changes against HEAD. Choose a base branch to compare.</Status>
  );
  if (base === null)
    return <p className="px-3 py-2 text-muted">This repository names no default branch.</p>;
  if (!listed?.length)
    return (
      <div className="overflow-y-auto">
        {heading}
        {invitation}
        <p className="px-3 py-2 text-muted">
          {commit ? (
            "No changes"
          ) : (
            <>
              No changes against <PathText text={base} />
            </>
          )}
        </p>
      </div>
    );
  const complete = !more && files.length > 0 && files.every((file) => counts.has(file.path));
  const totals = complete
    ? files.reduce(
        (sum, { path }) => {
          const lines = counts.get(path)!;
          return {
            added: sum.added + (lines.added ?? 0),
            removed: sum.removed + (lines.removed ?? 0),
          };
        },
        { added: 0, removed: 0 },
      )
    : null;
  const shown: Shown[] = files.map((file) => ({
    key: file.path,
    path: file.path,
    added: null,
    removed: null,
    body: null,
  }));
  return (
    <div className="flex min-h-0 flex-1">
      {list && !allHidden ? <FileList files={shown} look={look} /> : null}
      <Scroller>
        {line}
        {heading}
        {comparison && totals && (
          <div
            className="flex items-center px-3 py-1 text-small text-muted"
            aria-label="Comparison totals"
          >
            {files.length} {files.length === 1 ? "file" : "files"} <Counts {...totals} />
          </div>
        )}
        {invitation}
        {!commit && !fallback && !allHidden && (
          <p className="px-3 py-1.5 text-small text-muted">
            Compared with where this branch left <PathText text={base} />, uncommitted edits and new
            files included.
          </p>
        )}
        {files.map((file) => (
          <DiffSection
            key={file.path}
            session={session.id}
            request={{
              path: file.path,
              ...(file.oldPath && { oldPath: file.oldPath }),
              ...(commit
                ? { side: "commit", commit }
                : { side: "base", ...(comparison && { comparison }) }),
              ...(look.whitespace.ignored ? { ignoreWhitespace: true } : {}),
            }}
            counted={comparison ? counted : undefined}
            asOf={value.files}
            sectionKey={file.path}
            note={
              file.change === "renamed"
                ? "Renamed from " + plainText(file.oldPath!)
                : file.change === "added"
                  ? "New"
                  : file.change === "deleted"
                    ? "Deleted"
                    : undefined
            }
            look={look}
          />
        ))}
        {more ? <p className="px-3 py-1.5 text-small text-muted">More files differ.</p> : null}
      </Scroller>
    </div>
  );
}

type BranchCommit = BranchCommits["commits"][number];

function refreshCount(before: BranchCommits | undefined, next: BranchCommits) {
  if (!before || !next.more || next.base !== before.base) return 0;
  const overlap = next.commits.findIndex((item) => item.id === before.commits[0]?.id);
  if (
    overlap < 0 ||
    next.commits.slice(overlap).some((item, i) => item.id !== before.commits[i]?.id)
  )
    return 0;
  return before.commits.length + overlap;
}

function appendCommits(before: BranchCommits, next: BranchCommits) {
  const known = new Set(before.commits.map((item) => item.id));
  return {
    ...next,
    commits: [...before.commits, ...next.commits.filter((item) => !known.has(item.id))],
  };
}

function Commits({
  session,
  status,
  look,
  list,
  arranged,
  selected,
  select,
}: ComparisonProps & {
  status?: GitStatus | null;
  selected?: BranchCommit;
  select: (item?: BranchCommit) => void;
}) {
  const source = useGitSource();
  const { comparison, resolveBase } = look;
  const position = useRef(0);
  const [page, setPage] = useState<BranchCommits>();
  const [failure, setFailure] = useState<string>();
  const [request, ask] = useState<{ more: boolean; before?: BranchCommits }>();
  const [loading, setLoading] = useState(true);
  const lastStatus = useRef<GitStatus | null>(undefined);
  const refresh = useEffectEvent(() => {
    setLoading(true);
    ask({ more: false, before: page });
  });
  useEffect(() => {
    if (selected || status === undefined || status === lastStatus.current) return;
    lastStatus.current = status;
    refresh();
  }, [status, selected]);
  useEffect(() => {
    let live = true;
    if (!request) return;
    const read = async () => {
      const { before } = request;
      let current = request.more ? before : undefined;
      let target = 0;
      do {
        const count = current?.commits.length ?? 0;
        const result = await (comparison
          ? source.commits(session.id, count, comparison)
          : source.commits(session.id, count));
        if (!live) return;
        if (!result.ok) {
          setFailure(result.failure.message);
          return;
        }
        if (!current) target = refreshCount(before, result.value);
        current = current ? appendCommits(current, result.value) : result.value;
        if (current.commits.length === count) break;
      } while (current.more && current.commits.length < target);
      setFailure(undefined);
      if (comparison) resolveBase(current.base ?? undefined);
      setPage(current);
    };
    void read().then(() => {
      if (live) setLoading(false);
    });
    return () => {
      live = false;
    };
  }, [source, session.id, request, comparison, resolveBase]);
  const more = () => {
    setFailure(undefined);
    setLoading(true);
    ask({ more: !failure || !!request?.more, before: page });
  };
  if (selected)
    return (
      <>
        <button
          type="button"
          className="flex items-center gap-2 px-3 py-2 text-small hover:bg-hover"
          onClick={() => select(undefined)}
        >
          <ChevronRight aria-hidden className="size-3 shrink-0 rotate-180" />
          <span>Commits</span>
          <span className="font-code text-muted">{selected.id.slice(0, 8)}</span>
          <span className="truncate">
            <PathText text={selected.subject} />
          </span>
        </button>
        <ComparedFiles
          key={selected.id}
          session={session}
          look={{ ...look, range: selected.id }}
          list={list}
          arranged={arranged}
          commit={selected.id}
        />
      </>
    );
  return (
    <Scroller position={position}>
      {page?.scope && (
        <p className="px-3 py-2 text-small text-muted">
          {page.scope === "history"
            ? "Recent HEAD history" +
              (page.base === null && page.commits.length
                ? " · Choose a base branch to compare."
                : "")
            : "Commits outside " + plainText(page.base ?? "the base")}
        </p>
      )}
      {page?.commits.map((commit) => (
        <button
          type="button"
          key={commit.id}
          className="flex w-full flex-col px-3 py-1.5 text-left hover:bg-hover"
          onClick={() => select(commit)}
        >
          <span className="w-full truncate">
            <PathText text={commit.subject} />
          </span>
          <span className="flex gap-2 text-small text-muted">
            <span className="font-code">{commit.id.slice(0, 8)}</span>
            <span title={dateTimeText(commit.at)}>{sinceText(commit.at, Date.now())}</span>
          </span>
        </button>
      ))}
      {page && !page.commits.length ? (
        <Status>
          {page.scope === "history"
            ? "No commits yet"
            : page.base === null
              ? "This repository names no default branch."
              : "No commits on this branch"}
        </Status>
      ) : null}
      {loading ? (
        <Status>Reading commits…</Status>
      ) : failure ? (
        <Failure text={failure} retry={more} />
      ) : page?.more ? (
        <Button onClick={more}>Show more</Button>
      ) : null}
    </Scroller>
  );
}

const sessionBases = new WeakMap<ReturnType<typeof gitStoreFor>, GitComparison>();
const rangeItems = changeRanges.map((range) => ({ value: range, label: rangeLabels[range] }));

export function ChangesView({ session, branch }: { session: Session; branch?: string }) {
  const asked = useReveal();
  const reveal = asked?.session === session.id ? asked : null;
  const [selected, select] = useState<BranchCommit>();
  const [choice, setRange] = useState<ChangeRange>(reveal?.range ?? "session");
  const [shownReveal, setShownReveal] = useState<Reveal | null>(null);
  const [led, setLed] = useState<ChangesPlace | null>(null);
  const [showsHidden, setShowsHidden] = useState(false);
  const showHidden = (shown: boolean) => {
    setShowsHidden(shown);
    setLed(null);
  };
  const body = useRef<HTMLDivElement>(null);
  const [folds, setFolds] = useState<Look["folds"]>(new Map());
  const fold = useCallback(
    (key: string, open: boolean | undefined) =>
      setFolds((now) => {
        const next = new Map(now);
        if (open === undefined) next.delete(key);
        else next.set(key, open);
        return next;
      }),
    [],
  );
  const foldAll = (open: boolean) => setFolds(new Map(keys.map((key) => [key, open])));
  if (reveal && reveal !== shownReveal) {
    setShownReveal(reveal);
    setRange(reveal.range);
    if (reveal.range !== choice) setShowsHidden(false);
    if (reveal.commit) {
      select(reveal.commit);
      setFolds(new Map());
      setShowsHidden(false);
      setLed(null);
    } else setLed({ path: reveal.path });
  }
  const goTo = useCallback(
    (place: ChangesPlace) => {
      const section = fileAt(
        [...(body.current?.querySelectorAll<HTMLElement>("section[data-path]") ?? [])],
        place,
        ({ dataset }) => ({
          path: dataset.path!,
          commentPath: dataset.commentPath ?? null,
          side: dataset.side,
        }),
      );
      if (!section) return false;
      fold(decodeURIComponent(section.id.slice("changes-".length)), true);
      section.scrollIntoView?.({ block: "start" });
      section.querySelector("button")?.focus({ preventScroll: true });
      return true;
    },
    [fold],
  );
  useEffect(() => {
    if (led?.comment) report(goTo(led) ? "" : "This file is not in the changes shown now.");
  }, [led, goTo]);
  useEffect(() => {
    if (!reveal) return;
    if (reveal.commit) return revealed(reveal);
    const show = () => {
      if (!goTo(reveal)) return false;
      revealed(reveal);
      return true;
    };
    if (show()) return;
    const watcher = new MutationObserver(() => {
      if (show()) watcher.disconnect();
    });
    if (body.current) watcher.observe(body.current, { childList: true, subtree: true });
    return () => watcher.disconnect();
  }, [reveal, goTo]);
  const [wrap, setWrap] = useSavedSetting("changes.wrap");
  const comments = commentsOf(session.id);
  const [split, setSplit] = useState(false);
  const [ignoreWhitespace, setIgnoreWhitespace] = useSavedSetting("changes.ignoreWhitespace");
  const [start] = useSavedSetting("changes.start");
  const [list, setList] = useState(true);
  const source = useGitSource();
  const primary = useConnection();
  const connection = useMachineRows().find((m) => m.id === session.machine)?.connection ?? primary;
  const review = hasFeature(connection, gitBranchReviewFeature);
  const offersCommits = review || hasFeature(connection, gitCommitsFeature);
  const [base, setBase] = useState<GitComparison>(
    () => sessionBases.get(gitStoreFor(source, session.id, branch)) ?? "auto",
  );
  const [resolved, resolveBase] = useState<string>();
  const offersTurns =
    !!source.turnChanges && !!source.turnDiff && hasFeature(connection, gitTurnChangesFeature);
  const range =
    choice === "choose" && !offersTurns
      ? "turn"
      : choice === "commits" && !offersCommits
        ? "session"
        : choice;
  const [diffs, setDiffs] = useState(() => ({
    source,
    batcher: createDiffBatcher(source, createQueue(diffReadsAtOnce), diffFilesPerRequest),
  }));
  if (diffs.source !== source)
    setDiffs({
      source,
      batcher: createDiffBatcher(source, createQueue(diffReadsAtOnce), diffFilesPerRequest),
    });
  const [keys, setKeys] = useState<readonly string[]>([]);
  const [arranged] = useState<Arranged>(() => ({ setKeys }));
  const showingFiles = range !== "commits" || !!selected;
  const find = useFind(body, showingFiles ? keys : [], fold);
  const [filling] = useState(() => new Filling());
  const [problem, report] = useState("");
  const look: Look = {
    find,
    comparison: review ? base : undefined,
    resolveBase,
    report,
    comments,
    filling,
    diffs: diffs.batcher,
    wrap,
    split,
    whitespace: { ignored: ignoreWhitespace, shown: showsHidden, show: showHidden, led },
    startFolded: start === "folded",
    range,
    seen: seenFilesOf(session.id),
    folds,
    fold,
  };
  return (
    <div ref={body} tabIndex={-1} className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-b border-line px-3 py-1.5">
        <div className="w-48 min-w-0">
          <Select
            aria-label="Changes to show"
            items={rangeItems.filter(
              (item) =>
                (offersCommits || item.value !== "commits") &&
                (offersTurns || item.value !== "choose"),
            )}
            value={range}
            onValueChange={(next) => {
              select(undefined);
              setRange(next);
              setFolds(new Map());
              showHidden(false);
            }}
          />
        </div>
        {review && (range === "base" || (range === "commits" && !selected)) && (
          <ReviewBase
            session={session.id}
            choice={base}
            resolved={resolved}
            choose={(next) => {
              if (JSON.stringify(next) === JSON.stringify(base)) return;
              sessionBases.set(gitStoreFor(source, session.id, branch), next);
              setBase(next);
              resolveBase(undefined);
              setFolds(new Map());
              showHidden(false);
            }}
          />
        )}
        {showingFiles ? (
          <div className="flex items-center gap-1">
            <IconButton
              label="File list"
              icon={<PanelLeft />}
              pressed={list}
              onPressedChange={setList}
            />
            {range === "uncommitted" || range === "base" || range === "commits" ? (
              <IconButton
                label="Ignore whitespace"
                icon={<Space />}
                pressed={ignoreWhitespace}
                onPressedChange={(pressed) => {
                  setIgnoreWhitespace(pressed);
                  showHidden(false);
                }}
              />
            ) : null}
            <IconButton
              label="Side by side"
              icon={<Columns2 />}
              pressed={split}
              onPressedChange={setSplit}
            />
            <IconButton
              label="Wrap lines"
              icon={<WrapText />}
              pressed={wrap}
              onPressedChange={setWrap}
            />
            <IconButton
              label="Expand all"
              icon={<ChevronsUpDown />}
              onClick={() => foldAll(true)}
            />
            <IconButton
              label="Collapse all"
              icon={<ChevronsDownUp />}
              onClick={() => foldAll(false)}
            />
          </div>
        ) : null}
      </div>
      {find.field}
      {offersTurns && (range === "turn" || range === "choose") ? (
        <TurnChanges
          key={session.id + range}
          choose={range === "choose"}
          session={session}
          look={look}
          list={list}
          arranged={arranged}
          showUncommitted={() => setRange("uncommitted")}
        />
      ) : range === "session" || range === "turn" ? (
        <Recorded
          key={range}
          session={session}
          range={range}
          look={look}
          list={list}
          arranged={arranged}
          showUncommitted={() => setRange("uncommitted")}
        />
      ) : (
        <GitChanges
          key={JSON.stringify([range, look.comparison])}
          showUncommitted={() => setRange("uncommitted")}
          branch={branch}
          session={session}
          look={look}
          list={list}
          arranged={arranged}
          selected={selected}
          select={(commit) => {
            select(commit);
            setFolds(new Map());
            showHidden(false);
          }}
        />
      )}
      {problem ? (
        <p role="alert" className="px-3 py-2 text-error wrap-anywhere">
          {plainText(problem)}
        </p>
      ) : null}
      <CommentBar
        key={session.id}
        session={session}
        comments={comments}
        show={
          showingFiles ? ({ path, section }) => setLed({ path, section, comment: true }) : undefined
        }
      />
    </div>
  );
}
