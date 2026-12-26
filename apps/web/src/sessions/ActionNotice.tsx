import { CircleAlert, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { cut } from "../ui/cut";
import { IconButton } from "../ui/IconButton";
import type { RowAction } from "./data";
import type { Session } from "./model";
import type { Outcome } from "./project-actions";
import { newSessionTitle } from "./title";

/** How long a notice stays while neither the pointer nor the focus is inside it. */
export const noticeTime = 15_000;

const titleLimit = 60;
const messageLimit = 300;

export interface ActionFailure {
  /** Which action, in the order they were asked. */
  key: number;
  action: RowAction;
  title: string;
  message: string;
}

function noticeText(failure: ActionFailure) {
  return `Could not ${failure.action} "${cut(failure.title, titleLimit)}"`;
}

/**
  Runs row actions and keeps the notice of the last one that failed. A session is busy while an
  action on it is on its way. A reply to an action asked before the notice's own neither
  replaces nor clears it.
*/
export function useRowActions() {
  const [notice, setNotice] = useState<ActionFailure | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const asked = useRef(0);

  const run = useCallback(
    async (session: Session, action: RowAction, call: () => Promise<Outcome<void>>) => {
      const key = ++asked.current;
      const { id } = session;
      const title = session.title || newSessionTitle;
      setBusy((current) => new Set(current).add(id));
      let outcome: Outcome<void>;
      try {
        outcome = await call();
      } finally {
        setBusy((current) => {
          const next = new Set(current);
          next.delete(id);
          return next;
        });
      }
      if (outcome.ok) {
        setNotice((current) => (current && current.key < key ? null : current));
      } else {
        const { message } = outcome.failure;
        setNotice((current) =>
          current && current.key > key ? current : { key, action, title, message },
        );
      }
      return outcome.ok;
    },
    [],
  );

  const dismiss = useCallback(() => setNotice(null), []);
  return { notice, busy, run, dismiss };
}

function NoticeBody({
  failure,
  onTimeout,
  onDismiss,
}: {
  failure: ActionFailure;
  onTimeout: () => void;
  onDismiss: () => void;
}) {
  const [pointer, setPointer] = useState(false);
  const [focus, setFocus] = useState(false);
  useEffect(() => {
    if (pointer || focus) return;
    const timer = setTimeout(onTimeout, noticeTime);
    return () => clearTimeout(timer);
  }, [failure, pointer, focus, onTimeout]);
  return (
    <div
      data-notice=""
      onPointerEnter={() => setPointer(true)}
      onPointerLeave={() => setPointer(false)}
      onFocus={() => setFocus(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocus(false);
      }}
      className="mx-2 mb-2 flex shrink-0 items-start gap-2 rounded-card bg-fill py-1 pr-1 pl-2.5"
    >
      <CircleAlert aria-hidden className="mt-1.5 size-4 shrink-0 stroke-[1.75] text-error" />
      <div className="min-w-0 flex-1 py-1 [overflow-wrap:anywhere]">
        {failure.action !== "suggest a new name for" && (
          <p className="text-primary">
            Could not {failure.action} "<bdi>{cut(failure.title, titleLimit)}</bdi>"
          </p>
        )}
        <p
          className={
            failure.action === "suggest a new name for"
              ? "truncate text-small text-error"
              : "text-small text-muted"
          }
        >
          {cut(failure.message, messageLimit)}
        </p>
      </div>
      <IconButton label="Dismiss" icon={<X />} onClick={onDismiss} />
    </div>
  );
}

export function ActionNotice({
  notice,
  onTimeout,
  onDismiss,
}: {
  notice: ActionFailure | null;
  onTimeout: () => void;
  onDismiss: () => void;
}) {
  return (
    <>
      <div aria-live="polite" className="sr-only">
        {notice ? (
          <p key={notice.key}>
            {noticeText(notice)}. {cut(notice.message, messageLimit)}
          </p>
        ) : null}
      </div>
      {notice ? <NoticeBody failure={notice} onTimeout={onTimeout} onDismiss={onDismiss} /> : null}
    </>
  );
}
