import { Revealed } from "../ui/Revealed";
import { countOfNotes, type SentNotes as Sent } from "./notes";

/** The notes on a proof, in the message that sent them. */
export function SentNotes({ sent: { title, notes } }: { sent: Sent }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="font-medium wrap-anywhere">
        {countOfNotes(notes.length)} on <Revealed text={title} />
      </p>
      <ol className="flex flex-col gap-1.5">
        {notes.map(({ place, text }, index) => (
          <li key={index} className="flex gap-2">
            <span className="shrink-0 text-muted">{index + 1}</span>
            <span className="min-w-0">
              <span
                data-quote-body={`note ${index + 1} on “${title}”`}
                className="whitespace-pre-wrap wrap-anywhere"
              >
                <Revealed text={text} controls />
              </span>
              {place && (
                <span className="block text-small text-muted wrap-anywhere">
                  <Revealed text={place} />
                </span>
              )}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
