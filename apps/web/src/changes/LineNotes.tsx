import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { DiffView, type Hunk, type LineComments } from "../diff";
import { diffRange, selectedRows } from "./passages";
import { CurrentMatch } from "./Find";
import { Button } from "../ui/Button";
import { useAsk, DictatedField, finishBeforeSend, stopRecording } from "../composer";
import { useSource } from "../sessions";
import {
  placeComments,
  placeName,
  lineName,
  placeKey,
  useFileComments,
  type FileComments,
  type LineComment,
  type OpenComment,
  type Section,
  type SessionComments,
} from "./comments";

function InView({ children }: { children: ReactNode }) {
  return (
    <div className="sticky left-0 w-[100cqw] bg-sheet px-3 py-2 font-ui text-ui whitespace-normal">
      {children}
    </div>
  );
}

export function useFinishComment(comments: SessionComments) {
  const source = useSource();
  return useCallback(
    (next: () => void) => {
      const open = comments.draft();
      if (!open) return next();
      const session = source.getState()?.sessions.find((row) => row.id === comments.session);
      finishBeforeSend(comments.field(open), session?.agent ?? "", () => {
        if (comments.draft() === open) next();
      });
    },
    [comments, source],
  );
}

function Waiting({ comment, comments }: { comment: LineComment; comments: SessionComments }) {
  const finish = useFinishComment(comments);
  const [folded, fold] = useState(false);
  return (
    <InView>
      <button
        type="button"
        className="text-small text-muted hover:underline"
        onClick={() => fold(!folded)}
      >
        {folded ? "Show" : "Fold"} comment · {lineName(comment)}
      </button>
      <button
        type="button"
        hidden={folded}
        aria-label={`Change the comment: ${comment.text}`}
        onClick={() => finish(() => comments.edit(comment))}
        className="block w-full rounded-row bg-fill px-3 py-2 text-left break-words whitespace-pre-wrap text-primary hover:bg-hover"
      >
        {comment.text}
      </button>
    </InView>
  );
}

export function Passage({ comment }: { comment: LineComment }) {
  const start = comment.startLine ?? comment.line;
  return (
    <pre className="max-h-28 overflow-auto rounded-row bg-fill px-2 py-1 font-code text-code select-text">
      {comment.code
        .split("\n")
        .map((line, index) => (start === null ? line : `${start + index}  ${line}`))
        .join("\n")}
    </pre>
  );
}

export function Editor({
  open,
  comments,
  detached = false,
  missing = false,
}: {
  open: OpenComment;
  comments: SessionComments;
  detached?: boolean;
  missing?: boolean;
}) {
  useLayoutEffect(() => {
    if (!detached) return comments.showEditor(open);
  }, [comments, open, detached]);
  const field = useRef<HTMLTextAreaElement>(null);
  const [writing, setWriting] = useState(!open.origin || !open.isNew || !!open.text);
  const words = comments.field(open);
  const finish = useFinishComment(comments);
  useLayoutEffect(() => () => stopRecording(words, "finish"), [words]);
  const { text, dictation } = useSyncExternalStore(words.subscribe, words.read);
  const source = useSource();
  const ask = useAsk(
    source.getState()?.sessions.find((row) => row.id === comments.session) ?? null,
  );
  const save = () =>
    finish(() => {
      if (!open.isNew || open.text.trim()) comments.save();
    });
  const quote = () =>
    finish(() => {
      const range = open.startLine ? `${open.startLine}-${open.line}` : open.line;
      ask?.({
        kind: "cited",
        source: range ? `${open.path}:${range}` : open.path,
        text: open.code,
      });
      if (!open.text.trim()) comments.close();
    });
  const cancel = () => {
    stopRecording(words, "cancel");
    comments.close();
  };
  useEffect(() => {
    if (
      !writing ||
      (detached && !open.origin) ||
      document.activeElement?.hasAttribute("data-changes-find")
    )
      return;
    const element = field.current;
    element?.focus();
    element?.setSelectionRange(element.value.length, element.value.length);
  }, [detached, open, writing]);
  return (
    <InView>
      <div className="flex flex-col gap-2">
        <div className="break-words text-small">
          {placeName(open)}
          {open.startLine && open.line && ` · ${open.line - open.startLine + 1} lines`}
        </div>
        {missing && (
          <p role="status">Original lines unavailable or changed. Showing the saved passage.</p>
        )}
        {writing && <Passage comment={open} />}
        {writing && (
          <DictatedField
            note
            draft={words}
            session={comments.session}
            fieldRef={field}
            label="Comment"
            placeholder="Comment"
            rows={2}
            disabled={false}
            onEnter={save}
            onEscape={cancel}
          />
        )}
        <div className="flex flex-wrap gap-1.5">
          {writing && (
            <Button
              size="small"
              variant="primary"
              disabled={open.isNew && !text.trim() && !dictation}
              onClick={save}
            >
              {open.isNew ? "Add" : "Save"}
            </Button>
          )}
          <Button size="small" variant="quiet" onClick={cancel}>
            {writing ? "Cancel" : "Clear"}
          </Button>
          <Button
            size="small"
            variant="quiet"
            onClick={quote}
            disabled={!ask || (missing && !!open.origin)}
          >
            Quote
          </Button>
          {open.isNew && (
            <Button
              size="small"
              variant="quiet"
              disabled={missing && !writing}
              onClick={() => {
                setWriting(true);
                field.current?.focus();
              }}
            >
              Comment
            </Button>
          )}
          {open.isNew && !open.startLine && open.line && (
            <span className="self-center text-small text-muted">
              Shift-click another number to extend.
            </span>
          )}
        </div>
      </div>
    </InView>
  );
}

function inSection(section: Section | undefined, sections: FileComments["sections"]) {
  const other = section === "staged" ? sections?.unstaged : sections?.staged;
  return (comment: OpenComment) =>
    !section ||
    (comment.startLine && comment.section
      ? comment.section === section
      : !other ||
        (comment.section ?? "unstaged") === section ||
        !placeComments([comment], [other.hunks]).size);
}

export function useCommentLocations(
  comments: SessionComments,
  path: string | null,
  changes: readonly { hunks?: readonly Hunk[] }[] | null | undefined,
) {
  const { waiting, open } = useFileComments(comments, path);
  useLayoutEffect(() => {
    if (!changes?.length || (!waiting.length && !open)) return;
    const candidates = (open ? [...waiting, open] : waiting).filter(
      (comment) => !comment.origin && !comment.section,
    );
    if (!candidates.length) return;
    const placed = placeComments(
      candidates,
      changes.map((change) => change.hunks ?? []),
    );
    const found = new Set([...placed.values()].flat());
    const missing = candidates.filter((comment) => !found.has(comment));
    if (missing.length) return comments.reportMissing(missing);
  }, [comments, waiting, open, changes]);
}

/** The changes of one file, where each line takes a comment. */
export function CommentedDiffs({
  path,
  file,
  changes,
  section,
  comments,
  wrap,
  split,
}: {
  /** The file's path from the session's folder, which the comments name. */
  path: string | null;
  /** The path that gives the file its language. */
  file: string;
  /** What stands for each change: its lines, or what to show in place of them. */
  changes: readonly (
    | { hunks: readonly Hunk[]; linesOmitted?: number }
    | { hunks?: never; instead: ReactNode }
  )[];
  section?: Section;
  comments: SessionComments;
  wrap: boolean;
  split: boolean;
}) {
  const match = useContext(CurrentMatch);
  const finish = useFinishComment(comments);
  const { waiting, open, sections } = useFileComments(comments, path);
  const lines = useMemo(() => {
    if (path === null) return [];
    const all = changes.map((change) => change.hunks ?? []);
    const belongs = inSection(section, sections);
    const written = placeComments(
      waiting.filter((comment) => comment.id !== open?.id && belongs(comment)),
      all,
    );
    const writing = placeComments(open && belongs(open) ? [open] : [], all);
    const at = writing.keys().next().value;
    const marked = open && at ? selectedRows(all, at, open) : undefined;
    return changes.map((_, change): LineComments => ({
      selected: (hunk, row) => marked?.has(placeKey(change, hunk, row)) ?? false,
      choose: ({ hunk, row, ...line }, extend) =>
        finish(() => {
          const place = { ...line, section, at: placeKey(change, hunk, row) };
          comments.choose(path, place, extend, (anchor) =>
            at ? diffRange(all, anchor, place) : null,
          );
        }),
      below: (hunk, row) => {
        const at = placeKey(change, hunk, row);
        return (
          <>
            {written.get(at)?.map((comment) => (
              <Waiting key={comment.id} comment={comment} comments={comments} />
            ))}
            {writing.get(at)?.map((own) => (
              <Editor key={`${own.id}:${own.at}`} open={own} comments={comments} />
            ))}
          </>
        );
      },
    }));
  }, [changes, waiting, open, comments, path, section, sections, finish]);
  return (
    <div className="@container flex flex-col gap-1">
      {changes.map((change, index) =>
        change.hunks ? (
          <DiffView
            key={index}
            match={match?.change === index ? match : undefined}
            path={file}
            hunks={change.hunks}
            linesOmitted={change.linesOmitted}
            wrap={wrap}
            split={split}
            comments={lines[index]}
          />
        ) : (
          <div key={index}>{change.instead}</div>
        ),
      )}
    </div>
  );
}
