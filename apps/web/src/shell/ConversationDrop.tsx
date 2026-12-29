import {
  createContext,
  useContext,
  useRef,
  useState,
  type DragEvent,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { canDropFiles, dropFiles, HasDropSignAround, takesFiles } from "../composer";
import { missionsOf, type Session, type SessionSource, useSource } from "../sessions";
import { type AnswerLock, useAnswerLock } from "../ui/AnswerLock";

const Refusal = createContext<{ key: number; text: string } | null>(null);

const onItsPage = { onItsPage: true };

/** Says why files cannot be attached to a conversation that has something else than a box. */
function whyNoBox(source: SessionSource, { machine, mission }: Session, lock: AnswerLock | null) {
  const rows = mission && missionsOf(source, machine)?.snapshot().rows;
  const isArchived = !!rows?.get(mission!.id)?.data.archivedAt;
  const state = isArchived ? "This project is archived." : lock?.words;
  return [state, "Files cannot be attached here now."].filter(Boolean).join(" ");
}

/** Elements that are drawn elsewhere on the page pass their events on to here as well. */
const isInside = ({ currentTarget, target }: DragEvent) =>
  target instanceof Node && currentTarget.contains(target);

/** The whole of a conversation, which takes the files that are dropped on it. */
export function ConversationDrop({
  session,
  hasBox: isGiven,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  session: Session;
  /** Whether it has a message box now, unless it is locked. */
  hasBox: boolean;
  children: ReactNode;
}) {
  const lock = useAnswerLock();
  const hasBox = isGiven && !lock;
  const current = useSource();
  const source = current.forMachine?.(session.machine) ?? current;
  const [offers, setOffers] = useState(false);
  const [refusal, setRefusal] = useState<{ key: number; text: string } | null>(null);
  const over = useRef<EventTarget | null>(null);
  const checking = useRef<Promise<boolean> | null>(null);
  if (hasBox && refusal) setRefusal(null);

  const leave = () => {
    over.current = null;
    checking.current = null;
    setOffers(false);
  };
  const look = (event: DragEvent) => {
    if (!isInside(event) || !event.dataTransfer.types?.includes("Files")) return;
    event.preventDefault();
    over.current = event.target;
    if (!hasBox || (event.target as Element).closest?.(`[${takesFiles}]`)) {
      checking.current = null;
      return setOffers(false);
    }
    if (checking.current) return;
    const allowed = canDropFiles(source, session, event.dataTransfer.items, onItsPage);
    if (typeof allowed === "boolean") return setOffers(allowed);
    checking.current = allowed;
    void allowed.then((accepts) => {
      if (checking.current !== allowed) return;
      checking.current = null;
      setOffers(accepts);
    });
  };
  const drop = (event: DragEvent) => {
    if (event.defaultPrevented || !isInside(event)) return;
    if (!event.dataTransfer.types?.includes("Files")) return;
    event.preventDefault();
    if (hasBox)
      return void dropFiles(source, session, Array.from(event.dataTransfer.files), onItsPage);
    const text = whyNoBox(current, session, lock);
    setRefusal((before) => ({ key: (before?.key ?? 0) + 1, text }));
  };
  return (
    <div
      {...props}
      data-conversation={session.id}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      onDragEnter={look}
      onDragOver={look}
      onDragLeave={(event) => {
        if (event.target === over.current) leave();
      }}
      onDropCapture={leave}
      onDrop={drop}
    >
      <HasDropSignAround.Provider value>
        <Refusal.Provider value={refusal}>{children}</Refusal.Provider>
      </HasDropSignAround.Provider>
      {offers && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-card border-2 border-accent">
          <p className="floating-layer rounded-card px-3.5 py-2 text-ui text-accent">
            Drop to attach
          </p>
        </div>
      )}
    </div>
  );
}

/** Why the files that were dropped last on a conversation without a message box went nowhere. */
export function DropRefusal() {
  const refusal = useContext(Refusal);
  return (
    refusal && (
      <p key={refusal.key} role="alert" className="px-1 pb-1.5 text-small text-error">
        {refusal.text}
      </p>
    )
  );
}
