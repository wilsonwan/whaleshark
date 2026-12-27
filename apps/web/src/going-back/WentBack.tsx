import { Undo2 } from "lucide-react";
import { useSource, type Session } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Revealed } from "../ui/Revealed";
import { dismissQuestion, undoGoBack, useGoing, type Question } from "./store";

/** The end of a conversation that went back: how to undo it, and what was in the way. */
export function WentBack({ session }: { session: Session }) {
  const source = useSource();
  const archived = session.archivedAt !== null;
  const { busy, failure, question } = useGoing(source, session.id);
  return (
    <>
      {session.wentBack && (
        <div
          role="status"
          className="flex items-center gap-1.5 text-meta text-muted [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]"
        >
          <Undo2 aria-hidden />
          Went back
          <button
            type="button"
            disabled={busy || archived}
            onClick={() => void undoGoBack(source, session.id)}
            className="rounded-mark px-1 text-accent hover:underline disabled:opacity-50"
          >
            Undo
          </button>
          {archived && <span>Unarchive to undo.</span>}
        </div>
      )}
      {failure && (
        <p role="alert" className="text-small text-error wrap-anywhere">
          <Revealed text={failure} />
        </p>
      )}
      {question && !archived && (
        <LostFiles question={question} onClose={() => dismissQuestion(source, session.id)} />
      )}
    </>
  );
}

function LostFiles({ question, onClose }: { question: Question; onClose: () => void }) {
  const { kind, lost, answer } = question;
  return (
    <Dialog
      open
      title="Whaleshark cannot tell who made these changes"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      footer={
        <>
          <Button onClick={() => answer({ keepFiles: true })}>Keep all files as they are</Button>
          <Button variant="primary" onClick={() => answer({ confirmed: lost.token })}>
            {kind === "back" ? "Go back" : "Undo"}
          </Button>
        </>
      }
    >
      <p>These files change too, and what was done in them goes away:</p>
      <ul className="flex max-h-60 flex-col gap-0.5 overflow-y-auto">
        {lost.paths.map((path) => (
          <li key={path} className="font-mono text-small wrap-anywhere">
            <Revealed text={path} />
          </li>
        ))}
        {lost.more > 0 && <li className="text-small text-muted">and {lost.more} more</li>}
      </ul>
    </Dialog>
  );
}
