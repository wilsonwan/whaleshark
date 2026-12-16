import { ChevronRight, ChevronsDownUp, ChevronsUpDown, PanelLeft, WrapText } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { DiffView } from "../diff/DiffView";
import { lineCounts, type FileChange } from "../diff/model";
import { errorCode } from "@whaleshark/protocol";
import { gitStoreFor } from "../git/holder";
import { diffContent, fileLists, hiddenDiffText, type FileRow } from "../git/model";
import { PathText } from "../git/PathText";
import { createQueue, type Queue } from "../git/queue";
import { plainText, splitPath } from "../git/paths";
import { useGitSource, type DiffRequest, type GitDiff, type GitSource } from "../git/source";
import { shownHunks } from "../requests/model";
import type { Session } from "../sessions/model";
import { pathInside, useSessionFolder } from "../timeline/session-folder";
import { useEarlier, useFeed } from "../timeline/use-feed";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { count } from "../ui/count";
import { IconButton } from "../ui/IconButton";
import { Select } from "../ui/Select";
import { changeRanges, rangeLabels, recordedChanges, type ChangeRange } from "./model";

interface Shown {
  key: string;
  path: string;
  fullPath?: string;
  note?: string;
  added: number | null;
  removed: number | null;
  body: ReactNode;
}

interface Look {
  wrap: boolean;
  closed: ReadonlySet<string>;
  toggle: (key: string) => void;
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

function FileSection({ file, look }: { file: Shown; look: Look }) {
  const open = !look.closed.has(file.key);
  return (
    <section
      id={sectionId(file.key)}
      aria-label={plainText(file.path) + (file.note ? ", " + file.note : "")}
      className="min-w-0"
    >
      <button
        type="button"
        aria-expanded={open}
        title={file.fullPath && plainText(file.fullPath)}
        onClick={() => look.toggle(file.key)}
        className="sticky top-0 z-10 flex h-8 w-full items-center gap-1.5 border-b border-line bg-canvas px-3 text-left text-small hover:bg-hover"
      >
        <ChevronRight
          aria-hidden
          className={cx("size-3 shrink-0 text-muted", open && "rotate-90")}
        />
        <FileName path={file.path} />
        {file.note ? <span className="shrink-0 text-meta text-muted">{file.note}</span> : null}
        <Counts added={file.added} removed={file.removed} />
      </button>
      {open ? file.body : null}
    </section>
  );
}

const sectionId = (key: string) => "changes-" + encodeURIComponent(key);

function FileList({ files }: { files: readonly Shown[] }) {
  return (
    <nav
      aria-label="Changed files"
      className="flex w-44 shrink-0 flex-col overflow-y-auto border-r border-line py-1"
    >
      {files.map((file) => (
        <button
          key={file.key}
          type="button"
          title={plainText(file.fullPath ?? file.path)}
          onClick={() =>
            document.getElementById(sectionId(file.key))?.scrollIntoView({ block: "start" })
          }
          className="flex h-7 shrink-0 items-center gap-1 px-3 text-left text-small hover:bg-hover"
        >
          <span className="min-w-0 truncate">
            <PathText text={splitPath(file.path).name} />
          </span>
          {file.note ? <span className="shrink-0 text-meta text-muted">{file.note}</span> : null}
        </button>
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

function Failure({ text, retry }: { text: string; retry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2 px-3 py-2">
      <p className="text-error">{text}</p>
      <Button onClick={retry}>Try again</Button>
    </div>
  );
}

function ChangeDiffs({
  path,
  changes,
  wrap,
}: {
  path: string;
  changes: readonly FileChange[];
  wrap: boolean;
}) {
  return (
    <div className="flex flex-col gap-1">
      {changes.map((change, index) =>
        change.binary ? (
          <p key={index} className="px-3 py-1 text-small text-muted">
            A binary file changed.
          </p>
        ) : (
          <DiffView
            key={index}
            path={path}
            hunks={shownHunks(change.hunks)}
            linesOmitted={change.linesOmitted}
            wrap={wrap}
          />
        ),
      )}
    </div>
  );
}

function shownFromChanges(
  path: string,
  changes: readonly FileChange[],
  wrap: boolean,
  folder: string | null,
): Shown {
  const { added, removed } = lineCounts(changes.flatMap((change) => change.hunks ?? []));
  const shown = pathInside(path, folder);
  return {
    key: path,
    path: shown,
    fullPath: shown === path ? undefined : path,
    note: changes.length > 1 ? `${count(changes.length)} edits` : undefined,
    added,
    removed,
    body: <ChangeDiffs path={path} changes={changes} wrap={wrap} />,
  };
}

interface Arranged {
  setKeys: (keys: readonly string[]) => void;
}

function Files({
  files,
  look,
  list,
  arranged,
  before,
  after,
}: {
  files: readonly Shown[];
  look: Look;
  list: boolean;
  arranged: Arranged;
  before?: ReactNode;
  after?: ReactNode;
}) {
  const keys = files.map((file) => file.key).join("\n");
  const { setKeys } = arranged;
  useEffect(() => setKeys(keys ? keys.split("\n") : []), [keys, setKeys]);
  return (
    <div className="flex min-h-0 flex-1">
      {list && files.length > 0 ? <FileList files={files} /> : null}
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        {before}
        {files.map((file) => (
          <FileSection key={file.key} file={file} look={look} />
        ))}
        {after}
      </div>
    </div>
  );
}

function Recorded({
  session,
  range,
  look,
  list,
  arranged,
  showUncommitted,
}: {
  session: Session;
  range: "session" | "turn";
  look: Look;
  list: boolean;
  arranged: Arranged;
  showUncommitted: () => void;
}) {
  const { view, loadOlder, loadAll } = useFeed(session.id);
  const folder = useSessionFolder(session);
  const { timeline, loadingOlder } = view;
  const wanted = range === "session" || !timeline.items.some((item) => item.kind === "user");
  const load = range === "session" ? loadAll : loadOlder;
  const { failed, retry } = useEarlier(timeline, loadingOlder, wanted, load);
  if (failed) return <Failure text="Could not read the earlier conversation." retry={retry} />;
  if (!timeline.loaded || (wanted && timeline.hasOlder)) return <Status>Reading changes…</Status>;
  const recorded = recordedChanges(timeline.items, range);
  const files = recorded.files.map((file) =>
    shownFromChanges(file.path, file.changes, look.wrap, folder),
  );
  const commands = recorded.commandsRan ? (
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
  return (
    <Files
      files={files}
      look={look}
      list={list}
      arranged={arranged}
      before={commands}
      after={omitted}
    />
  );
}

type DiffRead =
  | { kind: "reading" }
  | { kind: "failed"; message: string }
  | { kind: "gone" }
  | { kind: "read"; result: GitDiff };

const diffReadsAtOnce = 8;

function useRowDiff(source: GitSource, session: string, row: FileRow, queue: Queue) {
  const [read, setRead] = useState<{ stamp: string; value: DiffRead }>();
  const [attempt, setAttempt] = useState(0);
  const staged = row.list === "staged";
  const request: DiffRequest = {
    path: row.path,
    ...(staged && row.oldPath !== undefined ? { oldPath: row.oldPath } : {}),
    side: staged ? "staged" : "unstaged",
  };
  const asked = JSON.stringify(request);
  const stamp = JSON.stringify([row.entry, asked, attempt]);
  useEffect(() => {
    let live = true;
    const gone = new AbortController();
    const read = () => source.diff(session, JSON.parse(asked) as DiffRequest);
    void queue.run(read, gone.signal).then((outcome) => {
      if (!live) return;
      setRead({
        stamp,
        value: outcome.ok
          ? { kind: "read", result: outcome.value }
          : outcome.failure.code === errorCode.notFound
            ? { kind: "gone" }
            : { kind: "failed", message: outcome.failure.message },
      });
    });
    return () => {
      live = false;
      gone.abort();
    };
  }, [source, session, asked, stamp, queue]);
  return {
    read: read?.stamp === stamp ? read.value : ({ kind: "reading" } as const),
    retry: () => setAttempt((n) => n + 1),
  };
}

const noChange = <p className="px-3 py-1 text-small text-muted">No changes here now.</p>;

function contentOf(result: GitDiff, path: string, wrap: boolean) {
  const content = diffContent(result);
  switch (content.kind) {
    case "lines":
      return {
        added: content.added,
        removed: content.removed,
        body: (
          <DiffView
            path={plainText(path)}
            hunks={content.hunks}
            linesOmitted={content.linesOmitted}
            wrap={wrap}
          />
        ),
      };
    case "hidden":
      return {
        added: content.added,
        removed: content.removed,
        body: <p className="px-3 py-1 text-small text-muted">{hiddenDiffText[content.reason]}</p>,
      };
    case "empty":
      return {
        added: null,
        removed: null,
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
        body: (
          <p className="px-3 py-1 text-small text-muted">
            Renamed from <PathText text={content.oldPath} />, with no changes to its lines.
          </p>
        ),
      };
    case "no-change":
      return { added: null, removed: null, body: noChange };
  }
}

function RowSection({
  source,
  session,
  row,
  look,
  queue,
}: {
  source: GitSource;
  session: string;
  row: FileRow;
  look: Look;
  queue: Queue;
}) {
  const { read, retry } = useRowDiff(source, session, row, queue);
  const shown = read.kind === "read" ? contentOf(read.result, row.path, look.wrap) : null;
  const file: Shown = {
    key: row.key,
    path: row.path,
    note: row.list === "staged" ? "Staged" : row.entry.kind === "untracked" ? "New" : undefined,
    added: shown?.added ?? null,
    removed: shown?.removed ?? null,
    body:
      read.kind === "reading" ? (
        <Status>Reading the diff…</Status>
      ) : read.kind === "failed" ? (
        <Failure text={read.message} retry={retry} />
      ) : (
        (shown?.body ?? noChange)
      ),
  };
  return <FileSection file={file} look={look} />;
}

function Uncommitted({
  session,
  branch,
  look,
  list,
  arranged,
}: {
  session: Session;
  branch?: string;
  look: Look;
  list: boolean;
  arranged: Arranged;
}) {
  const source = useGitSource();
  const store = gitStoreFor(source, session.id, branch);
  const [queue] = useState(() => createQueue(diffReadsAtOnce));
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  useEffect(() => store.attach(), [store]);
  const { status } = snapshot;
  const last =
    status.kind === "shown" ? status.status : status.kind === "failed" ? status.lastShown : null;
  const repository = last?.repository;
  const lists = repository ? fileLists(repository) : null;
  const rows = lists ? [...lists.conflicts, ...lists.staged, ...lists.changes] : [];
  const keys = rows.map((row) => row.key).join("\n");
  const { setKeys } = arranged;
  useEffect(() => setKeys(keys ? keys.split("\n") : []), [keys, setKeys]);
  if (status.kind === "failed" && !last)
    return <Failure text={status.failure.message} retry={store.retry} />;
  if (!last) return <Status>Reading changes…</Status>;
  if (repository === null || repository === undefined)
    return <p className="px-3 py-2 text-muted">This folder is not a Git repository.</p>;
  if (rows.length === 0) return <p className="px-3 py-2 text-muted">No changes to commit</p>;
  const shown: Shown[] = rows.map((row) => ({
    key: row.key,
    path: row.path,
    note: row.list === "staged" ? "Staged" : undefined,
    added: null,
    removed: null,
    body: null,
  }));
  return (
    <div className="flex min-h-0 flex-1">
      {list ? <FileList files={shown} /> : null}
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        {rows.map((row) => (
          <RowSection
            key={row.key}
            source={source}
            session={session.id}
            row={row}
            look={look}
            queue={queue}
          />
        ))}
      </div>
    </div>
  );
}

const rangeItems = changeRanges.map((range) => ({ value: range, label: rangeLabels[range] }));

export function ChangesView({ session, branch }: { session: Session; branch?: string }) {
  const [range, setRange] = useState<ChangeRange>("session");
  const [wrap, setWrap] = useState(false);
  const [list, setList] = useState(true);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const keys = useRef<readonly string[]>([]);
  const [arranged] = useState<Arranged>(() => ({
    setKeys: (next) => {
      keys.current = next;
    },
  }));
  const look: Look = {
    wrap,
    closed,
    toggle: (key) =>
      setClosed((now) => {
        const next = new Set(now);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-line px-3 py-1.5">
        <div className="w-48 min-w-0">
          <Select
            aria-label="Changes to show"
            items={rangeItems}
            value={range}
            onValueChange={(next) => {
              setRange(next);
              setClosed(new Set());
            }}
          />
        </div>
        <span className="min-w-0 flex-1" />
        <IconButton
          label="File list"
          icon={<PanelLeft />}
          pressed={list}
          onPressedChange={setList}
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
          onClick={() => setClosed(new Set())}
        />
        <IconButton
          label="Collapse all"
          icon={<ChevronsDownUp />}
          onClick={() => setClosed(new Set(keys.current))}
        />
      </div>
      {range === "session" || range === "turn" ? (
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
        <Uncommitted
          session={session}
          branch={branch}
          look={look}
          list={list}
          arranged={arranged}
        />
      )}
    </div>
  );
}
