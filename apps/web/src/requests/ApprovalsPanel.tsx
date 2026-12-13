import { Button as BaseButton } from "@base-ui/react/button";
import { CheckboxGroup } from "@base-ui/react/checkbox-group";
import { errorCode, maxSecretBytes, minSecretLength } from "@whaleshark/protocol";
import { Eye, EyeOff, LoaderCircle } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { machineOf } from "../composer/drafts";
import { focusComposer } from "../composer/focus";
import { DiffView } from "../diff/DiffView";
import { lineCounts, type FileChange } from "../diff/model";
import { useConnection, useSource, useSourceState, type SessionSource } from "../sessions/data";
import type { Failure } from "../sessions/project-actions";
import type { Session } from "../sessions/model";
import { openSession } from "../sessions/open";
import { Badge } from "../ui/Badge";
import { Button, type ButtonVariant } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { cx, disabledLook } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { RadioGroup } from "../ui/RadioGroup";
import { Revealed } from "../ui/Revealed";
import {
  arrivalWords,
  requestLabels,
  requestTitle,
  type Answer,
  type ApprovalDetails,
  type Question,
  type QuestionDetails,
  type Request,
  type RequestSummary,
  type SecretDetails,
  type TrustDetails,
} from "./model";
import { count } from "../ui/count";

/*
  The approvals panel: what the open session's agent asks, and the buttons that answer it. It
  shows the session's request, and goes only when the source reports the request gone. Nothing
  here answers a request on its own: every answer comes from a person's click or key press.
*/

/** Sends answers, and knows which button's answer is on its way. */
interface Answering {
  /** Sends an answer for the button with this key. */
  send: (button: string, answer: Answer) => void;
  busy: boolean;
  /** The key of the button whose answer is on its way. */
  sending: string | null;
}

interface AnswerStatus {
  busy: boolean;
  sending: string | null;
  failure: Failure | null;
}

function answerStatus() {
  const listeners = new Set<() => void>();
  let current: AnswerStatus = { busy: false, sending: null, failure: null };
  return {
    read: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update(next: AnswerStatus) {
      current = next;
      for (const listener of listeners) listener();
    },
  };
}

type StatusStore = ReturnType<typeof answerStatus>;
const submissions = new WeakMap<SessionSource, Map<string, StatusStore>>();

function trackSecret(
  source: SessionSource,
  key: string,
  session: string,
  request: string,
  status: StatusStore,
) {
  const pending = submissions.get(source) ?? new Map<string, StatusStore>();
  submissions.set(source, pending);
  pending.set(key, status);
  const release = () => {
    unsubscribe();
    if (pending.get(key) === status) pending.delete(key);
  };
  const unsubscribe = source.subscribe(() => {
    const current = source.getState()?.sessions.find((entry) => entry.id === session);
    if (current?.request?.id !== request) release();
  });
  return release;
}

/** A button of the panel. While an answer is on its way, it stays in the tab order, busy. */
function PanelButton({
  answering,
  name,
  variant = "default",
  disabled = false,
  onClick,
  children,
}: {
  answering: Answering;
  name: string;
  variant?: ButtonVariant;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  const sending = answering.sending === name;
  return (
    <Button
      variant={variant}
      disabled={answering.busy || disabled}
      focusableWhenDisabled
      aria-busy={answering.sending !== null || undefined}
      icon={sending ? <LoaderCircle aria-hidden data-spinner className="animate-spin" /> : null}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

/** The body, which scrolls, and the row of buttons below it, which stays in view. */
function Parts({ body, buttons }: { body: ReactNode; buttons: ReactNode }) {
  return (
    <>
      <div data-panel-body className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {body}
      </div>
      <div className="flex shrink-0 flex-wrap gap-2 border-t border-appr-border px-3 py-2.5">
        {buttons}
      </div>
    </>
  );
}

const codeBox =
  "rounded-md border border-line bg-elevated px-2.5 py-2 font-code text-code whitespace-pre-wrap text-primary wrap-anywhere";

function FileDiff({ change }: { change: FileChange }) {
  const counts = !change.binary && change.hunks.length > 0 ? lineCounts(change.hunks) : null;
  const path = change.change === "renamed" ? `${change.oldPath} → ${change.path}` : change.path;
  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-line bg-elevated">
      <div className="flex min-h-8 min-w-0 items-center gap-2 border-b border-line bg-surface px-3 py-1">
        <span className="min-w-0 flex-1 font-code text-code wrap-anywhere">
          <Revealed text={path} />
        </span>
        {counts ? (
          <span className="flex shrink-0 gap-1.5 font-code text-code">
            <span className="text-diff-add-fg">+{count(counts.added)}</span>
            <span className="text-diff-del-fg">−{count(counts.removed)}</span>
          </span>
        ) : null}
      </div>
      {change.binary ? (
        <p className="px-3 py-2 text-small text-muted">Binary file</p>
      ) : change.hunks.length > 0 ? (
        <DiffView path={change.path} hunks={change.hunks} full />
      ) : null}
    </div>
  );
}

function ApprovalBody({ details, answering }: { details: ApprovalDetails; answering: Answering }) {
  const { subject, choices } = details;
  const primary = choices.findIndex((choice) => choice.allows);
  let body: ReactNode;
  switch (subject.kind) {
    case "command":
      body = (
        <pre className={codeBox}>
          <Revealed text={subject.command} />
        </pre>
      );
      break;
    case "edit":
      body = (
        <div className="flex flex-col gap-2">
          {subject.changes.map((change, index) => (
            <FileDiff key={`${index}:${change.path}`} change={change} />
          ))}
          {subject.changesOmitted ? (
            <p className="text-small text-muted">
              {count(subject.changesOmitted)} more{" "}
              {subject.changesOmitted === 1 ? "change" : "changes"} not shown
            </p>
          ) : null}
        </div>
      );
      break;
    case "tool":
      body = (
        <div className="flex flex-col gap-1.5">
          <p className="text-ui font-semibold wrap-anywhere">
            <Revealed text={subject.name} />
          </p>
          {subject.input === null ? null : (
            <pre className={codeBox}>
              <Revealed text={subject.input} />
            </pre>
          )}
        </div>
      );
      break;
  }
  return (
    <Parts
      body={body}
      buttons={choices.map((choice, index) => (
        <PanelButton
          key={choice.id}
          answering={answering}
          name={`choice:${choice.id}`}
          variant={index === primary ? "primary" : "default"}
          onClick={() =>
            answering.send(`choice:${choice.id}`, { kind: "approval", choice: choice.id })
          }
        >
          {choice.label}
        </PanelButton>
      ))}
    />
  );
}

interface QuestionState {
  /** The indexes of the options chosen. */
  chosen: readonly number[];
  written: string;
}

const answered = (state: QuestionState) => state.chosen.length > 0 || state.written.trim() !== "";

function QuestionView({
  question,
  state,
  onChange,
  onEnter,
}: {
  question: Question;
  state: QuestionState;
  onChange: (state: QuestionState) => void;
  onEnter: () => void;
}) {
  const textId = useId();
  const options = question.options.map((option, index) => ({
    value: String(index),
    label: option.label,
    description: option.description,
  }));
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-col gap-0.5">
        {question.header ? (
          <p className="text-micro text-muted uppercase wrap-anywhere">{question.header}</p>
        ) : null}
        <p id={textId} className="text-prose wrap-anywhere">
          {question.text}
        </p>
      </div>
      {options.length === 0 ? null : question.multiple ? (
        <CheckboxGroup
          aria-labelledby={textId}
          value={state.chosen.map(String)}
          onValueChange={(value) => onChange({ ...state, chosen: value.map(Number) })}
          className="flex min-w-0 flex-col items-start gap-2"
        >
          {options.map((option) => (
            <Checkbox
              key={option.value}
              value={option.value}
              label={option.label}
              description={option.description}
            />
          ))}
        </CheckboxGroup>
      ) : (
        <RadioGroup
          aria-labelledby={textId}
          options={options}
          value={state.chosen.length > 0 ? String(state.chosen[0]) : null}
          // A chosen option clears the written answer.
          onValueChange={(value) => onChange({ chosen: [Number(value)], written: "" })}
        />
      )}
      {question.written ? (
        <Input
          aria-label="Your answer"
          placeholder="Your answer"
          value={state.written}
          onChange={(event) => {
            const written = event.target.value;
            // For a question of one choice, writing clears the chosen option.
            onChange({ chosen: question.multiple ? state.chosen : [], written });
          }}
          onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            onEnter();
          }}
        />
      ) : null}
    </div>
  );
}

function QuestionBody({ details, answering }: { details: QuestionDetails; answering: Answering }) {
  const [states, setStates] = useState<readonly QuestionState[]>(() =>
    details.questions.map(() => ({ chosen: [], written: "" })),
  );
  const ready = states.every(answered);
  const sendAnswer = () => {
    if (!ready || answering.busy) return;
    const answers = details.questions.map((question, index) => {
      const state = states[index]!;
      const written = state.written.trim();
      return {
        chosen: state.chosen.map((option) => question.options[option]!.label),
        written: written === "" ? null : state.written,
      };
    });
    answering.send("send", { kind: "question", answers });
  };
  return (
    <Parts
      body={
        <div className="flex flex-col gap-4">
          {details.questions.map((question, index) => (
            <QuestionView
              key={index}
              question={question}
              state={states[index]!}
              onChange={(state) =>
                setStates((list) => list.map((entry, at) => (at === index ? state : entry)))
              }
              onEnter={sendAnswer}
            />
          ))}
        </div>
      }
      buttons={
        <>
          <PanelButton
            answering={answering}
            name="send"
            variant="primary"
            disabled={!ready}
            onClick={sendAnswer}
          >
            Send answer
          </PanelButton>
          <PanelButton
            answering={answering}
            name="dismiss"
            onClick={() => answering.send("dismiss", { kind: "question", answers: null })}
          >
            Dismiss
          </PanelButton>
        </>
      }
    />
  );
}

function checkSecret(value: string, notice = "") {
  if (value.includes("\0"))
    return { ready: false, message: "The secret cannot hold a NUL character" };
  if (value.length > maxSecretBytes || new TextEncoder().encode(value).length > maxSecretBytes)
    return { ready: false, message: "The secret is too long" };
  const ready = Array.from(value).length >= minSecretLength;
  return {
    ready,
    message: notice || (!ready && value ? `Use at least ${minSecretLength} characters` : ""),
  };
}

function clearSecret(input: HTMLInputElement) {
  input.value = "";
  input.type = "password";
}

function SecretBody({ details, answering }: { details: SecretDetails; answering: Answering }) {
  const field = useRef<HTMLInputElement>(null);
  const feedback = useId();
  const [check, setCheck] = useState(() => checkSecret(""));
  const [shown, setShown] = useState(false);
  const [fieldKey, setFieldKey] = useState(0);
  useLayoutEffect(() => {
    const input = field.current!;
    return () => clearSecret(input);
  }, [fieldKey]);

  function insert(input: HTMLInputElement, text: string) {
    if (answering.busy || !text) return;
    let end = text.length;
    while (end && (text[end - 1] === "\n" || text[end - 1] === "\r")) end--;
    const line = text.slice(0, end);
    if (/[\r\n]/.test(line)) {
      setCheck({
        ...checkSecret(input.value),
        message: "A secret of several lines cannot be given here",
      });
      return;
    }
    const start = input.selectionStart!;
    input.value = input.value.slice(0, start) + line + input.value.slice(input.selectionEnd!);
    input.setSelectionRange(start + line.length, start + line.length);
    setCheck(
      checkSecret(input.value, end < text.length ? "The line break at the end was left out" : ""),
    );
  }

  function submit(provide: boolean) {
    const input = field.current!;
    if (answering.busy || (provide && !checkSecret(input.value).ready)) return;
    const value = provide ? input.value : null;
    clearSecret(input);
    // Chromium keeps Undo and Redo on the input even after its value is cleared.
    setFieldKey((key) => key + 1);
    setCheck(checkSecret(""));
    setShown(false);
    answering.send(provide ? "provide" : "decline", { kind: "secret", value });
  }
  return (
    <Parts
      body={
        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-0.5 text-prose wrap-anywhere">
            <p>
              <Revealed text={details.what} />
            </p>
            {details.why ? (
              <p className="text-muted">
                <Revealed text={details.why} />
              </p>
            ) : null}
          </div>
          <div className="flex items-center gap-1">
            <Input
              key={fieldKey}
              type={shown ? "text" : "password"}
              aria-label={details.what}
              ref={field}
              disabled={answering.busy}
              aria-describedby={feedback}
              spellCheck={false}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              onChange={(event) => setCheck(checkSecret(event.currentTarget.value))}
              onPaste={(event) => {
                event.preventDefault();
                insert(event.currentTarget, event.clipboardData.getData("text/plain"));
              }}
              onDrop={(event) => {
                event.preventDefault();
                insert(event.currentTarget, event.dataTransfer.getData("text/plain"));
              }}
              onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229)
                  return;
                event.preventDefault();
                submit(true);
              }}
              mono
            />
            <IconButton
              label={shown ? "Hide" : "Show"}
              icon={shown ? <EyeOff /> : <Eye />}
              disabled={answering.busy}
              focusableWhenDisabled
              onClick={() => setShown((value) => !value)}
            />
          </div>
          <p id={feedback} role="status" className="text-small text-muted">
            {check.message}
          </p>
        </div>
      }
      buttons={
        <>
          <PanelButton
            answering={answering}
            name="provide"
            variant="primary"
            disabled={!check.ready}
            onClick={() => submit(true)}
          >
            Provide
          </PanelButton>
          <PanelButton answering={answering} name="decline" onClick={() => submit(false)}>
            Decline
          </PanelButton>
        </>
      }
    />
  );
}

function TrustBody({ details, answering }: { details: TrustDetails; answering: Answering }) {
  return (
    <Parts
      body={
        <div className="flex flex-col gap-2">
          <p className={codeBox}>
            <Revealed text={details.folder} />
          </p>
          {details.why ? (
            <p className="text-prose text-muted wrap-anywhere">{details.why}</p>
          ) : null}
        </div>
      }
      buttons={
        <>
          <PanelButton
            answering={answering}
            name="trust"
            variant="primary"
            onClick={() => answering.send("trust", { kind: "trust", trusted: true })}
          >
            Trust
          </PanelButton>
          <PanelButton
            answering={answering}
            name="distrust"
            onClick={() => answering.send("distrust", { kind: "trust", trusted: false })}
          >
            Don't trust
          </PanelButton>
        </>
      }
    />
  );
}

/** "1 other session waiting", which opens the other session whose request is oldest. */
function OthersWaiting({ session, busy }: { session: Session; busy: boolean }) {
  const source = useSource();
  const state = useSourceState();
  const others = useMemo(
    () =>
      (state?.sessions ?? [])
        .filter((other) => other.id !== session.id && other.state === "needs-you")
        .sort(
          (a, b) =>
            (a.state === "needs-you" ? a.request.at : 0) -
              (b.state === "needs-you" ? b.request.at : 0) || (a.id < b.id ? -1 : 1),
        ),
    [state, session.id],
  );
  const oldest = others[0];
  if (!oldest) return null;
  return (
    <BaseButton
      disabled={busy}
      focusableWhenDisabled
      onClick={() => openSession(source.forMachine?.(oldest.machine) ?? source, oldest)}
      className={cx(
        "shrink-0 rounded-sm text-small text-muted",
        "not-data-disabled:hover:text-primary not-data-disabled:hover:underline",
        disabledLook,
      )}
    >
      {count(others.length)} other {others.length === 1 ? "session" : "sessions"} waiting
    </BaseButton>
  );
}

type Loaded =
  | { key: string; status: "failed"; message: string }
  | { key: string; status: "loaded"; request: Request };

function useRequestDetails(session: string, summary: string) {
  const source = useSource();
  const key = JSON.stringify([machineOf(useConnection()), session, summary]);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void source.requestDetails(session, summary).then((outcome) => {
      if (!current) return;
      setLoaded(
        outcome.ok
          ? { key, status: "loaded", request: outcome.value }
          : { key, status: "failed", message: outcome.failure.message },
      );
    });
    return () => {
      current = false;
    };
  }, [source, session, summary, key, attempt]);
  const retry = useCallback(() => {
    setLoaded(null);
    setAttempt((count) => count + 1);
  }, []);
  return { key, loaded: loaded?.key === key ? loaded : null, retry };
}

function LoadingLine({ loaded, onRetry }: { loaded: Loaded | null; onRetry: () => void }) {
  const line = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={line}
      role="status"
      tabIndex={-1}
      className="flex flex-wrap items-center gap-2 px-3 pb-3 text-small outline-none"
    >
      {loaded?.status === "failed" ? (
        <>
          <span className="min-w-0 text-error wrap-anywhere">{loaded.message}</span>
          <Button
            onClick={() => {
              onRetry();
              line.current?.focus();
            }}
          >
            Try again
          </Button>
        </>
      ) : (
        <span className="text-muted">Loading the request…</span>
      )}
    </div>
  );
}

/**
  The open session's request, between the timeline and the composer. It takes at most half the
  height of the session view, and its body scrolls with the buttons in view below.
*/
export function ApprovalsPanel({
  session,
  request: summary,
}: {
  session: Session;
  request: RequestSummary;
}) {
  const source = useSource();
  const titleId = useId();
  const root = useRef<HTMLElement>(null);
  const { key, loaded, retry } = useRequestDetails(session.id, summary.id);
  const request = loaded?.status === "loaded" ? loaded.request : null;
  const status = useMemo(() => submissions.get(source)?.get(key) ?? answerStatus(), [source, key]);
  const { sending, failure, busy } = useSyncExternalStore(status.subscribe, status.read);
  const answering: Answering = {
    busy,
    sending,
    send(button, answer) {
      if (status.read().busy || !request) return;
      const secret = request.kind === "secret";
      const release = secret ? trackSecret(source, key, session.id, request.id, status) : undefined;
      status.update({ busy: true, sending: button, failure: null });
      void source.answer(session.id, request.id, answer).then((outcome) => {
        const failure = outcome.ok ? null : outcome.failure;
        const busy = (secret && outcome.ok) || failure?.code === errorCode.requestClosed;
        if (!busy) release?.();
        status.update({ busy, sending: null, failure });
      });
    },
  };

  // Focus that was in the panel moves to the composer when the panel goes, or when what had
  // it, such as the "other sessions" button, goes.
  const hadFocus = useRef(false);
  const sessionId = useRef(session.id);
  sessionId.current = session.id;
  useLayoutEffect(() => {
    const element = root.current;
    return () => {
      if (element?.contains(document.activeElement)) focusComposer(sessionId.current);
    };
  }, []);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (hadFocus.current && (!active || active === document.body)) {
      hadFocus.current = false;
      focusComposer(session.id);
    }
  });

  let body: ReactNode = <LoadingLine loaded={loaded} onRetry={retry} />;
  switch (request?.kind) {
    case "approval":
      body = <ApprovalBody key={key} details={request} answering={answering} />;
      break;
    case "question":
      body = <QuestionBody key={key} details={request} answering={answering} />;
      break;
    case "secret":
      body = <SecretBody key={key} details={request} answering={answering} />;
      break;
    case "trust":
      body = <TrustBody key={key} details={request} answering={answering} />;
      break;
  }

  return (
    <section
      ref={root}
      aria-labelledby={titleId}
      data-request-panel=""
      onFocus={() => (hadFocus.current = true)}
      onBlur={(event) => {
        const next = event.relatedTarget;
        // A focused element that is removed loses focus to nothing: that is kept as focus
        // still in the panel, so it can move to the composer.
        if (next === null && !(event.target as Node).isConnected) return;
        hadFocus.current = next instanceof Node && event.currentTarget.contains(next);
      }}
      className="flex min-h-0 flex-col rounded-lg border border-appr-border bg-appr"
    >
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 pt-2.5 pb-2">
        <Badge variant="approval">{requestLabels[summary.kind]}</Badge>
        <h2 id={titleId} className="min-w-0 flex-1 text-ui font-semibold wrap-anywhere">
          {request ? requestTitle(request) : arrivalWords[summary.kind]}
        </h2>
        <OthersWaiting session={session} busy={sending !== null} />
      </div>
      {request?.kind === "approval" && request.reason ? (
        <p className="shrink-0 px-3 pb-2 text-small text-muted wrap-anywhere">{request.reason}</p>
      ) : null}
      {body}
      <p
        role="alert"
        className="shrink-0 px-3 pb-2 text-small text-error wrap-anywhere empty:hidden"
      >
        {failure?.message}
      </p>
    </section>
  );
}
