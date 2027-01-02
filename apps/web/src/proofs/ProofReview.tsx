import { useFullScreenDialog } from "../layout";
import { useFollowUpDelivery } from "../delivery";
import {
  SelectionArea,
  machineOf,
  activeRecording,
  finishBeforeSend,
  worktreeBlock,
} from "../composer";
import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { useMemo, useState } from "react";
import { currentAgent, useCapabilities } from "../new-session";
import { VisualsOf } from "../pages";
import { agentRunning, useConnection, useSource, type Session } from "../sessions";
import type { ProofItem } from "../timeline";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { SegmentedControl } from "../ui/SegmentedControl";
import { placeText, takenMessage } from "./notes";
import { NoteBox } from "./NoteBox";
import { PictureStage, type StageProps } from "./PictureStage";
import { PrototypeStage } from "./PrototypeStage";
import { VideoStage } from "./VideoStage";
import { maxNotes, reviewOf, useReview, type Mark, type Note, type Review } from "./reviews";
import { notesChanged, sendNotes } from "./send";

const sides = [
  { value: "before", label: "Before" },
  { value: "after", label: "After" },
] as const;

function NoteRow({
  note,
  title,
  number,
  isChosen,
  review,
  onChoose,
}: {
  title: string;
  note: Note;
  number: number;
  isChosen: boolean;
  review: Review;
  onChoose: () => void;
}) {
  const text = note.words.read().text.trim();
  const place = placeText({ ...note, text });
  return (
    <li className="group flex items-start gap-1">
      <button
        type="button"
        aria-pressed={isChosen}
        onClick={onChoose}
        className="flex min-w-0 flex-1 items-start gap-2.5 rounded-row py-1 text-left"
      >
        <span aria-hidden className="mt-1.5 size-2 shrink-0 rounded-full bg-mark" />
        <span className="min-w-0">
          <span
            data-quote-body={text ? `note ${number} on “${title}”` : undefined}
            className={cx(
              "block select-text whitespace-pre-wrap wrap-anywhere",
              !text && "text-muted",
            )}
          >
            {text ? <Revealed text={text} controls /> : "Nothing written yet"}
          </span>
          <span className="block text-small text-muted wrap-anywhere">
            <Revealed text={[String(number), place].filter(Boolean).join(" · ")} />
          </span>
        </span>
      </button>
      <IconButton
        label={`Remove note ${number}`}
        icon={<X />}
        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
        disabled={review.isSending()}
        onClick={() => review.remove(note)}
      />
    </li>
  );
}

/** What the agent built, large, for the person to mark and to answer. */
export function ProofReview({
  item,
  session,
  close,
  onSent,
}: {
  item: ProofItem;
  session: Session;
  close: () => void;
  /** Called once the person took it, or sent notes on it. */
  onSent?: (hasNotes: boolean) => void;
}) {
  useFullScreenDialog();
  const source = useSource();
  const connection = useConnection();
  const capabilities = useCapabilities(source, session.agent);
  const followUp = useFollowUpDelivery(connection, capabilities.steer);
  const machine = machineOf(connection);
  const review = useMemo(
    () => reviewOf(session.id, item.proof, machine),
    [session.id, item.proof, machine],
  );
  const { notes, chosen, isSending, failure } = useReview(review);
  const [side, setSide] = useState<"before" | "after">("after");
  const { shows, title, advice } = item;
  const blocked =
    connection.source === "server" && !connection.live
      ? "Not connected"
      : session.archivedAt === null
        ? worktreeBlock(session)
        : "This session is archived";
  const written = review.written().length;
  const hasNotes = written > 0 || notes.some((note) => activeRecording(note.words));
  /** Work is taken as it is in a project only. Elsewhere the person answers in the chat. */
  const takes = session.mission !== undefined;

  function choose(note: Note | undefined) {
    if (note?.picture) setSide(note.picture);
    review.choose(note);
  }
  async function deliver() {
    let problem: string | null = null;
    review.setSending(true);
    try {
      const support = hasNotes
        ? (await currentAgent(source, session.agent))?.capabilities
        : capabilities;
      if (!support) {
        problem = "Couldn’t check whether pictures are supported. Try again.";
        return;
      }
      const { images } = support;
      const delivery = agentRunning(session) ? followUp : "start";
      problem = hasNotes
        ? await sendNotes(
            source,
            { session: session.id, title, review },
            { delivery, takesPictures: images },
          )
        : await review.reply
            .send(source, session.id, takenMessage(title), delivery)
            .then((outcome) => (outcome.ok ? null : outcome.failure.message));
      if (problem !== null) return;
      review.clear();
      close();
      onSent?.(hasNotes);
    } finally {
      review.setSending(false, problem);
    }
  }
  function send() {
    if (review.isSending() || review.refresh()) return;
    const spoken = review.notes().find((note) => activeRecording(note.words));
    if (spoken)
      return finishBeforeSend(spoken.words, session.agent, () => {
        if (review.refresh() || !review.notes().some(({ words }) => words === spoken.words))
          return review.setSending(false, notesChanged);
        send();
      });
    if (hasNotes && !review.written().length) return;
    review.choose(undefined);
    void deliver();
  }

  const stage: StageProps = {
    session: session.id,
    item: item.id,
    title,
    pinsOn: (isShown) =>
      notes.flatMap((note, index) =>
        isShown(note)
          ? [{ id: note.id, number: index + 1, x: note.x, y: note.y, isChosen: note === chosen }]
          : [],
      ),
    onMark: (mark: Mark) => review.mark(mark),
    onChoose: (id) => choose(notes.find((note) => note.id === id)),
    box: chosen && (
      <NoteBox note={chosen} review={review} session={session.id} disabled={isSending} />
    ),
  };
  return (
    <Dialog.Root open onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Popup className="no-drag fixed inset-0 z-50 flex flex-col bg-sheet text-ui text-primary outline-none md:flex-row">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center gap-3 p-4">
            {shows.kind === "comparison" && (
              <SegmentedControl
                aria-label="Which picture"
                options={sides}
                value={side}
                onValueChange={(next) => {
                  review.choose(undefined);
                  setSide(next);
                }}
              />
            )}
            <div className="[container-type:size] flex min-h-0 w-full flex-1 items-center justify-center">
              {shows.kind === "prototype" ? (
                <VisualsOf session={session}>
                  <PrototypeStage
                    close={close}
                    {...stage}
                    page={shows.page}
                    chosen={chosen}
                    onMark={(mark) => review.mark(mark)}
                    onElement={(note, element) => review.nameElement(note, element)}
                  />
                </VisualsOf>
              ) : shows.kind === "video" ? (
                <VideoStage
                  {...stage}
                  video={shows}
                  chosen={chosen}
                  moments={notes.flatMap(({ id, at }, index) =>
                    at === undefined ? [] : [{ id, number: index + 1, at }],
                  )}
                  onLeave={close}
                />
              ) : (
                <PictureStage
                  {...stage}
                  key={shows.kind === "comparison" ? side : "picture"}
                  picture={shows.kind === "comparison" ? side : "picture"}
                />
              )}
            </div>
          </div>
          <SelectionArea session={session} close={close}>
            <div className="flex max-h-1/2 shrink-0 flex-col gap-3 p-4 md:max-h-none md:w-75">
              <div className="flex items-start gap-2">
                <Dialog.Title className="min-w-0 flex-1 pt-1 text-title wrap-anywhere">
                  <Revealed text={title} />
                </Dialog.Title>
                <Dialog.Close render={<IconButton label="Close" icon={<X />} />} />
              </div>
              <p data-quote-body={`the proof “${title}”`} className="select-text wrap-anywhere">
                <Revealed text={advice} />
              </p>
              <p className="text-small text-muted">
                {notes.length >= maxNotes
                  ? `One message takes at most ${maxNotes} notes.`
                  : shows.kind === "prototype"
                    ? "Try it. Choose Mark it to mark a place."
                    : shows.kind === "video"
                      ? "Press on the picture to mark a place. The video stops there."
                      : "Press on the picture to mark a place."}
              </p>
              <ol
                aria-label="Notes"
                className="-mx-1 flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-1"
              >
                {notes.map((note, index) => (
                  <NoteRow
                    key={note.id}
                    note={note}
                    title={title}
                    number={index + 1}
                    isChosen={note === chosen}
                    review={review}
                    onChoose={() => choose(note)}
                  />
                ))}
              </ol>
              <div role="alert" className="text-small text-error wrap-anywhere empty:hidden">
                {failure}
              </div>
              {(hasNotes || takes) && (
                <div>
                  <Button
                    variant="primary"
                    focusableWhenDisabled
                    disabled={!!blocked || isSending || review.unreadable}
                    title={blocked}
                    onClick={send}
                  >
                    {hasNotes ? "Send my notes" : "Take it"}
                  </Button>
                </div>
              )}
            </div>
          </SelectionArea>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
