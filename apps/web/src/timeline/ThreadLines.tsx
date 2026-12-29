import { useState } from "react";
import { type CurveTo, lineButton, LineRow, ThreadButton, type ThreadNote } from "../missions";
import { useKeepInPlace } from "../ui/keep-in-place";
import { threadCount } from "./news";
import { Chevron, SeveralThreads } from "./NewsLine";
import { mostLines } from "./thread-notes";

function Lines({
  notes,
  curve,
  isIndented,
}: {
  notes: readonly ThreadNote[];
  curve?: CurveTo | undefined;
  isIndented?: boolean;
}) {
  return notes.map((note) => (
    <LineRow key={note.thread.id} curve={curve} isIndented={isIndented}>
      <ThreadButton note={note} />
    </LineRow>
  ));
}

/** A line for each thread, of which many are only counted at first. */
export function ThreadLines({
  notes,
  curve,
}: {
  notes: readonly ThreadNote[];
  curve?: CurveTo | undefined;
}) {
  const [areAllShown, setAllShown] = useState(false);
  const keep = useKeepInPlace();
  const isCut = !areAllShown && notes.length > mostLines;
  const shown = isCut ? notes.slice(0, mostLines - 1) : notes;
  return (
    <div className="flex min-w-0 flex-col">
      <Lines notes={shown} curve={curve} />
      {isCut && (
        <LineRow curve={curve}>
          <button
            type="button"
            className={lineButton}
            onClick={() => keep(() => setAllShown(true))}
          >
            and {notes.length - shown.length} more
          </button>
        </LineRow>
      )}
    </div>
  );
}

/** The one line above a sentence that is about threads. */
export function LineAbove({ notes }: { notes: readonly ThreadNote[] }) {
  const [open, setOpen] = useState(false);
  const keep = useKeepInPlace();
  return (
    <div className="mb-1 flex min-w-0 flex-col">
      {notes.length === 1 ? (
        <Lines notes={notes} curve="below" />
      ) : (
        <>
          <LineRow curve={open ? undefined : "below"} isIndented>
            <button
              type="button"
              aria-expanded={open}
              className={lineButton}
              onClick={() => keep(() => setOpen(!open))}
            >
              <SeveralThreads words={threadCount(notes.length)} />
              <Chevron open={open} />
            </button>
          </LineRow>
          {open && <Lines notes={notes} isIndented />}
        </>
      )}
    </div>
  );
}
