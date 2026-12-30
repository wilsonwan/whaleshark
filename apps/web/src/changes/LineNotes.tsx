import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { DiffView, type Hunk, type LineComments } from "../diff";
import { CurrentMatch } from "./Find";
import { Button } from "../ui/Button";
import { DictatedField, finishBeforeSend, stopRecording } from "../composer";
import { useSource } from "../sessions";
import {
  placeComments,
  placeKey,
  useFileComments,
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

function useFinishComment(comments: SessionComments) {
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
  return (
    <InView>
      <button
        type="button"
        aria-label={`Change the comment: ${comment.text}`}
        onClick={() => finish(() => comments.edit(comment))}
        className="block w-full rounded-row bg-fill px-3 py-2 text-left break-words whitespace-pre-wrap text-primary hover:bg-hover"
      >
        {comment.text}
      </button>
    </InView>
  );
}

export function Editor({
  open,
  comments,
  detached = false,
}: {
  open: OpenComment;
  comments: SessionComments;
  detached?: boolean;
}) {
  useLayoutEffect(() => {
    if (!detached) return comments.showEditor(open);
  }, [comments, open, detached]);
  const field = useRef<HTMLTextAreaElement>(null);
  const words = comments.field(open);
  const finish = useFinishComment(comments);
  useLayoutEffect(() => () => stopRecording(words, "finish"), [words]);
  const save = () => finish(() => comments.save());
  const cancel = () => {
    stopRecording(words, "cancel");
    comments.close();
  };
  useEffect(() => {
    if (detached || document.activeElement?.hasAttribute("data-changes-find")) return;
    const element = field.current;
    element?.focus();
    element?.setSelectionRange(element.value.length, element.value.length);
  }, [detached, open]);
  return (
    <InView>
      <div className="flex flex-col gap-2">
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
        <div className="flex gap-1.5">
          <Button size="small" variant="primary" onClick={save}>
            {open.isNew ? "Add" : "Save"}
          </Button>
          <Button size="small" variant="quiet" onClick={cancel}>
            Cancel
          </Button>
        </div>
      </div>
    </InView>
  );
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
    const other = section === "staged" ? sections?.unstaged : sections?.staged;
    const belongs = (comment: OpenComment) =>
      !section ||
      !other ||
      (comment.section ?? "unstaged") === section ||
      !placeComments([comment], [other]).size;
    const written = placeComments(
      waiting.filter((comment) => comment.id !== open?.id && belongs(comment)),
      all,
    );
    const writing = placeComments(open && belongs(open) ? [open] : [], all);
    return changes.map((_, change): LineComments => ({
      choose: ({ hunk, row, ...line }) =>
        finish(() => comments.open(path, { ...line, section, at: placeKey(change, hunk, row) })),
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
