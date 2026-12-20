import { CheckboxGroup } from "@base-ui/react/checkbox-group";
import { errorCode, maxSecretBytes, minSecretLength } from "@whaleshark/protocol";
import {
  BellDot,
  ClipboardCheck,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  MessageCircleQuestionMark,
  ShieldCheck,
} from "lucide-react";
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
import { useConnection, useSource, type SessionSource } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import type { Failure } from "../sessions/project-actions";
import type { Session } from "../sessions/model";
import { Button, type ButtonVariant } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { count } from "../ui/count";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { RadioGroup } from "../ui/RadioGroup";
import { Revealed } from "../ui/Revealed";
import { ScrollArea } from "../ui/ScrollArea";
import {
  arrivalWords,
  requestLabels,
  requestTitle,
  shownHunks,
  type Answer,
  type ApprovalDetails,
  type Question,
  type QuestionDetails,
  type Request,
  type RequestSummary,
  type SecretDetails,
  type TrustDetails,
} from "./model";

interface Answering {
  send: (button: string, answer: Answer) => void;
  busy: boolean;
  sending: string | null;
}

interface AnswerStatus {
  busy: boolean;
  sending: string | null;
  failure: Failure | null;
  draft?: readonly QuestionState[];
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
const responses = new WeakMap<SessionSource, Map<string, StatusStore>>();

function trackRequest(
  source: SessionSource,
  key: string,
  session: string,
  request: RequestSummary,
  status: StatusStore,
) {
  const pending = responses.get(source) ?? new Map<string, StatusStore>();
  if (pending.get(key) === status) return;
  responses.set(source, pending);
  pending.set(key, status);
  const release = () => {
    unsubscribe();
    stopConnection();
    if (pending.get(key) === status) pending.delete(key);
    if (status.read().draft) status.update({ ...status.read(), draft: undefined });
  };
  const unsubscribe = source.subscribe(() => {
    const current = source.getState()?.sessions.find((entry) => entry.id === session);
    if (current?.request?.id !== request.id || current.request.seq !== request.seq) release();
  });
  const stopConnection = source.subscribeConnection(() => {
    if (!ready(source.getConnection())) release();
  });
}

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
      icon={sending ? <Clock aria-hidden data-pending className="text-muted" /> : null}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

const requestIcons = {
  approval: ClipboardCheck,
  question: MessageCircleQuestionMark,
  secret: KeyRound,
  trust: ShieldCheck,
  unknown: BellDot,
};

function Header({
  id,
  request,
  summary,
}: {
  id: string;
  request: Request | null;
  summary: RequestSummary;
}) {
  const kind = request?.kind ?? summary.kind;
  const Icon = requestIcons[kind];
  const label = requestLabels[kind];
  const title = request ? requestTitle(request) : arrivalWords[kind];
  const named = title.toLowerCase().includes(label.toLowerCase());
  return (
    <div className="flex min-w-0 items-start gap-2">
      <span
        className={cx(
          "flex h-5 shrink-0 items-center justify-center gap-1 rounded-md bg-appr-badge text-meta font-medium text-appr-badge-fg",
          named ? "w-5" : "px-1.5",
        )}
      >
        <Icon aria-hidden className="size-3.5" />
        {!named && label}
      </span>
      <h2 id={id} className="min-w-0 text-ui font-semibold wrap-anywhere">
        {title}
      </h2>
    </div>
  );
}

interface BodyProps<T> {
  header: ReactNode;
  details: T;
  answering: Answering;
}

function Parts({
  header,
  body,
  buttons,
}: {
  header: ReactNode;
  body: ReactNode;
  buttons?: ReactNode;
}) {
  return (
    <>
      <ScrollArea className="peer flex-1">
        <div data-panel-body className="space-y-2 px-3 pt-2.5 pb-1 [contain:inline-size]">
          {header}
          {body}
        </div>
      </ScrollArea>
      {buttons && (
        <div className="flex max-h-[max(2.75rem,25cqh)] shrink-0 flex-wrap gap-2 overflow-y-auto overscroll-contain px-3 py-1.5 peer-data-overflow-y-end:shadow-[inset_0_1px_var(--status-appr-border)]">
          {buttons}
        </div>
      )}
    </>
  );
}

const codeBox =
  "rounded-md bg-elevated px-2.5 py-2 font-code text-code whitespace-pre-wrap text-primary wrap-anywhere";

function FileDiff({ change: given }: { change: FileChange }) {
  const change: FileChange = given.binary ? given : { ...given, hunks: shownHunks(given.hunks) };
  const counts = !change.binary && change.hunks.length > 0 ? lineCounts(change.hunks) : null;
  const path = change.change === "renamed" ? `${change.oldPath} → ${change.path}` : change.path;
  return (
    <div className="min-w-0 overflow-hidden rounded-lg bg-elevated">
      <div className="flex min-h-8 min-w-0 items-center gap-2  bg-surface px-3 py-1">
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

function ApprovalBody({ header, details, answering }: BodyProps<ApprovalDetails>) {
  const { subject, choices } = details;
  const reason = details.reason ? (
    <p className="text-small text-muted wrap-anywhere">{details.reason}</p>
  ) : null;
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
      header={header}
      body={
        <>
          {subject.kind !== "command" && reason}
          {body}
          {subject.kind === "command" && reason}
        </>
      }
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
  chosen: readonly number[];
  written: string;
}

const answered = (state: QuestionState) => state.chosen.length > 0 || state.written.trim() !== "";

function QuestionView({
  question,
  state,
  disabled,
  onChange,
  onEnter,
}: {
  question: Question;
  state: QuestionState;
  disabled: boolean;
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
          disabled={disabled}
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
          disabled={disabled}
          options={options}
          value={state.chosen.length > 0 ? String(state.chosen[0]) : null}
          onValueChange={(value) => onChange({ chosen: [Number(value)], written: "" })}
        />
      )}
      {question.written ? (
        <Input
          aria-label="Your answer"
          disabled={disabled}
          placeholder="Your answer"
          value={state.written}
          onChange={(event) => {
            const written = event.target.value;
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

function QuestionBody({
  header,
  details,
  answering,
  draft,
  onEdit,
}: BodyProps<QuestionDetails> & {
  draft?: readonly QuestionState[];
  onEdit: (draft: readonly QuestionState[]) => void;
}) {
  const states = draft ?? details.questions.map(() => ({ chosen: [], written: "" }));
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
      header={header}
      body={
        <div className="flex flex-col gap-2">
          {details.questions.map((question, index) => (
            <QuestionView
              key={index}
              question={question}
              state={states[index]!}
              disabled={answering.busy}
              onChange={(state) =>
                onEdit(states.map((entry, at) => (at === index ? state : entry)))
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

function SecretBody({ header, details, answering }: BodyProps<SecretDetails>) {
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
      header={header}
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

function TrustBody({ header, details, answering }: BodyProps<TrustDetails>) {
  return (
    <Parts
      header={header}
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

type Loaded =
  | { key: string; status: "failed"; message: string }
  | { key: string; status: "loaded"; request: Request };

function useRequestDetails(session: string, { id, seq }: RequestSummary) {
  const source = useSource();
  const connection = useConnection();
  const key = JSON.stringify([source.routeKey, machineOf(connection), session, id, seq]);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void source.requestDetails(session, id).then((outcome) => {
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
  }, [source, session, id, key, attempt]);
  const retry = useCallback(() => {
    setLoaded(null);
    setAttempt((count) => count + 1);
  }, []);
  return { key, loaded: loaded?.key === key ? loaded : null, retry, connected: ready(connection) };
}

function LoadingLine({ loaded, onRetry }: { loaded: Loaded | null; onRetry: () => void }) {
  const line = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={line}
      role="status"
      tabIndex={-1}
      className="flex flex-wrap items-center gap-2 pb-2 text-small outline-none"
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
  It takes at most half the height of the session view, and its body scrolls with the buttons
  in view below.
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
  const { key, loaded, retry, connected } = useRequestDetails(session.id, summary);
  const request = loaded?.status === "loaded" ? loaded.request : null;
  const status = useMemo(() => responses.get(source)?.get(key) ?? answerStatus(), [source, key]);
  const { sending, failure, busy, draft } = useSyncExternalStore(status.subscribe, status.read);
  const answering: Answering = {
    busy: busy || !connected,
    sending,
    send(button, answer) {
      if (status.read().busy || !request || !ready(source.getConnection())) return;
      trackRequest(source, key, session.id, summary, status);
      status.update({ ...status.read(), busy: true, sending: button, failure: null });
      void source.answer(session.id, request.id, answer).then((outcome) => {
        const failure = outcome.ok ? null : outcome.failure;
        const busy = outcome.ok || failure?.code === errorCode.requestClosed;
        status.update({
          busy,
          sending: null,
          failure,
          draft: busy ? undefined : status.read().draft,
        });
      });
    },
  };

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

  const header = <Header id={titleId} request={request} summary={summary} />;
  let body: ReactNode;
  switch (request?.kind) {
    case undefined:
      body = <Parts header={header} body={<LoadingLine loaded={loaded} onRetry={retry} />} />;
      break;
    case "approval":
      body = <ApprovalBody key={key} header={header} details={request} answering={answering} />;
      break;
    case "question":
      body = (
        <QuestionBody
          key={key}
          header={header}
          details={request}
          answering={answering}
          draft={draft}
          onEdit={(draft) => {
            trackRequest(source, key, session.id, summary, status);
            status.update({ ...status.read(), draft });
          }}
        />
      );
      break;
    case "secret":
      body = (
        <SecretBody key={key + connected} header={header} details={request} answering={answering} />
      );
      break;
    case "trust":
      body = <TrustBody key={key} header={header} details={request} answering={answering} />;
      break;
  }

  return (
    <section
      ref={root}
      aria-labelledby={titleId}
      tabIndex={-1}
      data-request-panel=""
      onFocus={() => (hadFocus.current = true)}
      onBlur={(event) => {
        const next = event.relatedTarget;
        // A focused element that is removed loses focus to nothing: that is kept as focus
        // still in the panel, so it can move to the composer.
        if (next === null && !(event.target as Node).isConnected) return;
        hadFocus.current = next instanceof Node && event.currentTarget.contains(next);
      }}
      className="flex min-h-0 flex-col rounded-lg border border-appr-border bg-appr outline-offset-[-2px] motion-safe:transition-[opacity,translate] motion-safe:duration-(--motion-panel) motion-safe:starting:translate-y-1 motion-safe:starting:opacity-85"
    >
      {body}
      <p
        role="alert"
        className="max-h-[12cqh] shrink-0 overflow-y-auto px-3 pb-2 text-small text-error wrap-anywhere empty:hidden"
      >
        {failure?.message}
      </p>
    </section>
  );
}
