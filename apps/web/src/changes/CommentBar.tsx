import { useFollowUpDelivery } from "../delivery";
import { maxMessageLength, messageKeysFeature } from "@whaleshark/protocol";
import { List, X } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { focusComposer, sessionDraft, worktreeBlock } from "../composer";
import { PathText } from "../git";
import { useCapabilities } from "../new-session";
import { agentRunning, hasFeature, useConnection, useSource, type Session } from "../sessions";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Popover } from "../ui/Popover";
import { Editor } from "./LineNotes";
import { commentsMessage, placeName, type LineComment, type SessionComments } from "./comments";

/** How long Undo stays after a comment is removed. */
export const undoTime = 8000;

function CommentList({
  waiting,
  comments,
  show,
}: {
  waiting: readonly LineComment[];
  comments: SessionComments;
  show: ((comment: LineComment) => void) | undefined;
}) {
  const [shown, setShown] = useState(false);
  return (
    <Popover
      label="Comments"
      size="large"
      align="start"
      open={shown}
      onOpenChange={setShown}
      trigger={<IconButton label="Show the comments" icon={<List />} />}
    >
      <ul className="flex flex-col gap-3">
        {waiting.map((comment) => (
          <li key={comment.id} className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <button
                type="button"
                title="Go to the file"
                disabled={!show}
                className="block max-w-full truncate text-left text-small text-muted enabled:hover:text-primary enabled:hover:underline"
                onClick={() => {
                  setShown(false);
                  show?.(comment);
                }}
              >
                <PathText text={placeName(comment)} />
              </button>
              <p className="break-words whitespace-pre-wrap">{comment.text}</p>
            </div>
            <IconButton
              label="Remove the comment"
              icon={<X />}
              onClick={() => comments.remove(comment)}
            />
          </li>
        ))}
      </ul>
    </Popover>
  );
}

/** Sends every waiting comment to the session in one message. */
export function CommentBar({
  session,
  comments,
  show,
}: {
  session: Session;
  comments: SessionComments;
  /** Goes to the file of a comment. Absent while no files are shown. */
  show?: (comment: LineComment) => void;
}) {
  const source = useSource();
  const connection = useConnection();
  const { steer } = useCapabilities(source, session.agent);
  const followUp = useFollowUpDelivery(connection, steer);
  const waiting = useSyncExternalStore(comments.subscribe, comments.waiting, comments.waiting);
  const editing = useSyncExternalStore(comments.subscribe, comments.draft, comments.draft);
  const detached = useSyncExternalStore(comments.subscribe, comments.detached, comments.detached);
  const saved = useSyncExternalStore(comments.subscribe, comments.saved, comments.saved);
  const removed = useSyncExternalStore(comments.subscribe, comments.removed, comments.removed);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    if (!removed) return;
    const timer = setTimeout(() => comments.forgetRemoved(), undoTime);
    return () => clearTimeout(timer);
  }, [removed, comments]);
  if (waiting.length === 0 && !removed && saved && !detached) return null;
  const blocked = editing
    ? "Finish or cancel the comment first"
    : connection.source === "server" && !connection.live
      ? "Not connected"
      : session.archivedAt === null
        ? worktreeBlock(session)
        : "This session is archived";
  const count = waiting.length === 1 ? "1 comment" : `${waiting.length} comments`;
  const addToMessage = () => {
    const draft = sessionDraft(source, session.id);
    if (draft.read().taking) return;
    const written = comments.ready();
    if (!written) return;
    const excerpt = {
      kind: "comments" as const,
      source: count,
      text: commentsMessage(written),
    };
    if (!draft.saveExcerpt(excerpt)) {
      setFailure("Could not save the message on this device.");
      return;
    }
    setFailure(null);
    comments.sent(written);
    focusComposer(session.id);
  };
  const send = async () => {
    const written = comments.ready();
    if (!written) return;
    const text = commentsMessage(written);
    if (Array.from(text).length > maxMessageLength) {
      setFailure("The comments are too long for one message. Remove some of them.");
      return;
    }
    setFailure(null);
    const keyed = connection.source === "server" && hasFeature(connection, messageKeysFeature);
    const key = keyed ? comments.prepareKey(text) : undefined;
    if (key === null) return;
    setSending(true);
    const delivery = agentRunning(session) ? followUp : "start";
    const outcome = key
      ? await source.send(session.id, text, delivery, undefined, undefined, key)
      : await source.send(session.id, text, delivery);
    setSending(false);
    if (outcome.ok) comments.sent(written);
    else setFailure(outcome.failure.message);
  };
  return (
    <div className="flex shrink-0 flex-col gap-1.5 px-3 py-2">
      {detached && (
        <div className="@container">
          <Editor key={detached.id} open={detached} comments={comments} detached />
        </div>
      )}
      <div role="alert" className="text-small text-error empty:hidden">
        {failure}
      </div>
      {!saved && (
        <div role="alert" className="flex items-center gap-2 text-small text-error">
          Could not save comment changes on this device.
          <Button size="small" variant="quiet" onClick={() => comments.persist()}>
            Retry saving
          </Button>
        </div>
      )}
      <div className="flex items-center gap-1.5">
        {waiting.length ? (
          <>
            <Button
              variant="primary"
              disabled={!!blocked || sending}
              title={blocked}
              onClick={() => void send()}
            >
              Send {count}
            </Button>
            <Button
              variant="quiet"
              disabled={!!blocked || sending}
              title={blocked ?? "Write more around the comments"}
              onClick={addToMessage}
            >
              Add to message
            </Button>
            <CommentList waiting={waiting} comments={comments} show={show} />
          </>
        ) : null}
        {removed ? (
          <p role="status" className="ml-auto flex items-center gap-1 text-small text-muted">
            Comment removed
            <Button size="small" variant="quiet" onClick={() => comments.undoRemove()}>
              Undo
            </Button>
          </p>
        ) : null}
      </div>
    </div>
  );
}
