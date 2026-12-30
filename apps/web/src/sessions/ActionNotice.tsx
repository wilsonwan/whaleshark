import { CircleAlert, X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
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

interface Notice {
  summary?: string;
  failures: ActionFailure[];
  /** Which action, in the order they were asked. */
  key: number;
}

interface ActionFailure {
  id: string;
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
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const pending = useRef(new Set<string>());
  const asked = useRef(0);

  const beginBatch = useCallback(() => {
    const key = ++asked.current;
    const failures: ActionFailure[] = [];
    async function run(session: Session, action: RowAction, call: () => Promise<Outcome<void>>) {
      const { id } = session;
      pending.current.add(id);
      setBusy(new Set(pending.current));
      try {
        const outcome = await call();
        if (!outcome.ok)
          failures.push({
            id,
            action,
            title: session.title || newSessionTitle,
            message: outcome.failure.message,
          });
        return outcome.ok;
      } catch (error) {
        failures.push({
          id,
          action,
          title: session.title || newSessionTitle,
          message: error instanceof Error ? error.message : "The action did not finish.",
        });
        return false;
      } finally {
        pending.current.delete(id);
        setBusy(new Set(pending.current));
      }
    }
    function finish(summary?: string) {
      const next = failures.length || summary ? { key, failures, summary } : null;
      setNotice((current) => (current && current.key > key ? current : next));
    }
    return { key, run, failures, finish, busy: (id: string) => pending.current.has(id) };
  }, []);

  const run = useCallback(
    async (session: Session, action: RowAction, call: () => Promise<Outcome<void>>) => {
      const batch = beginBatch();
      const ok = await batch.run(session, action, call);
      batch.finish();
      return ok;
    },
    [beginBatch],
  );

  const dismiss = useCallback(() => setNotice(null), []);
  return { notice, busy, run, beginBatch, dismiss };
}

function NoticeBody({
  notice,
  children,
  onTimeout,
  onDismiss,
}: {
  notice: Notice;
  children?: ReactNode;
  onTimeout: () => void;
  onDismiss: () => void;
}) {
  const [pointer, setPointer] = useState(false);
  const [focus, setFocus] = useState(false);
  useEffect(() => {
    if (pointer || focus) return;
    const timer = setTimeout(onTimeout, noticeTime);
    return () => clearTimeout(timer);
  }, [notice, pointer, focus, onTimeout]);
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
      {notice.failures.length > 0 && (
        <CircleAlert aria-hidden className="mt-1.5 size-4 shrink-0 stroke-[1.75] text-error" />
      )}
      <div className="min-w-0 flex-1 py-1 [overflow-wrap:anywhere]">
        {notice.summary && <p>{notice.summary}</p>}
        <div className="max-h-40 overflow-y-auto">
          {notice.failures.map((failure) => (
            <div key={JSON.stringify([failure.id, failure.action])}>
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
          ))}
        </div>
        {children}
      </div>
      <IconButton label="Dismiss" icon={<X />} onClick={onDismiss} />
    </div>
  );
}

export function ActionNotice({
  children,
  notice,
  onTimeout,
  onDismiss,
}: {
  notice: Notice | null;
  children?: ReactNode;
  onTimeout: () => void;
  onDismiss: () => void;
}) {
  return (
    <>
      <div aria-live="polite" className="sr-only">
        {notice ? (
          <p key={notice.key}>
            {notice.summary && `${notice.summary}. `}
            {notice.failures
              .map((failure) => `${noticeText(failure)}. ${cut(failure.message, messageLimit)}`)
              .join(" ")}
          </p>
        ) : null}
      </div>
      {notice ? (
        <NoticeBody notice={notice} onTimeout={onTimeout} onDismiss={onDismiss}>
          {children}
        </NoticeBody>
      ) : null}
    </>
  );
}
