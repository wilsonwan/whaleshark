import { Button as BaseButton } from "@base-ui/react/button";
import { CheckboxGroup } from "@base-ui/react/checkbox-group";
import { Eye, EyeOff, LoaderCircle } from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { focusComposer } from "../composer/focus";
import { DiffView } from "../diff/DiffView";
import { lineCounts, type FileChange } from "../diff/model";
import { useSource, useSourceState } from "../sessions/data";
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
  requestLabels,
  requestTitle,
  type Answer,
  type ApprovalDetails,
  type OpenRequest,
  type Question,
  type QuestionDetails,
  type SecretDetails,
  type TrustDetails,
} from "./model";

/*
  The approvals panel: what the open session's agent asks, and the buttons that answer it. It
  shows the session's request, and goes only when the source reports the request gone. Nothing
  here answers a request on its own: every answer comes from a person's click or key press.
*/

/** Sends answers, and knows which button's answer is on its way. */
interface Answering {
  /** Sends an answer for the button with this key. */
  send: (button: string, answer: Answer) => void;
  /** Whether an answer to this request is on its way. */
  busy: boolean;
  /** The key of the button whose answer is on its way. */
  sending: string | null;
}

const count = (value: number) => value.toLocaleString("en-GB");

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
      aria-busy={answering.busy || undefined}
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
        </div>
      );
      break;
    case "tool":
      body = (
        <div className="flex flex-col gap-1.5">
          <p className="text-ui font-semibold wrap-anywhere">
            <Revealed text={subject.name} />
          </p>
          <pre className={codeBox}>
            <Revealed text={subject.input} />
          </pre>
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

function SecretBody({ details, answering }: { details: SecretDetails; answering: Answering }) {
  // The value lives only here, until it is sent.
  const [value, setValue] = useState("");
  const [shown, setShown] = useState(false);
  const provide = () => {
    if (!value || answering.busy) return;
    const given = value;
    setValue("");
    setShown(false);
    answering.send("provide", { kind: "secret", value: given });
  };
  return (
    <Parts
      body={
        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-0.5 text-prose wrap-anywhere">
            <p>{details.what}</p>
            {details.why ? <p className="text-muted">{details.why}</p> : null}
          </div>
          <div className="flex items-center gap-1">
            <Input
              type={shown ? "text" : "password"}
              aria-label={details.what}
              value={value}
              spellCheck={false}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                provide();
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
        </div>
      }
      buttons={
        <>
          <PanelButton
            answering={answering}
            name="provide"
            variant="primary"
            disabled={!value}
            onClick={provide}
          >
            Provide
          </PanelButton>
          <PanelButton
            answering={answering}
            name="decline"
            onClick={() => answering.send("decline", { kind: "secret", value: null })}
          >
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
          <p className={codeBox}>{details.folder}</p>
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
      onClick={() => openSession(source, oldest)}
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

/**
  The open session's request, between the timeline and the composer. It takes at most half the
  height of the session view, and its body scrolls with the buttons in view below.
*/
export function ApprovalsPanel({ session, request }: { session: Session; request: OpenRequest }) {
  const source = useSource();
  const titleId = useId();
  const root = useRef<HTMLElement>(null);
  const key = `${session.id}/${request.id}`;
  const [sending, setSending] = useState<{ key: string; button: string } | null>(null);
  const busy = sending?.key === key;
  const answering: Answering = {
    busy,
    sending: busy ? sending.button : null,
    send(button, answer) {
      if (busy) return;
      const entry = { key, button };
      setSending(entry);
      void source
        .answer(session.id, request.id, answer)
        .finally(() => setSending((current) => (current === entry ? null : current)));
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

  let body: ReactNode;
  switch (request.kind) {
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
        <Badge variant="approval">{requestLabels[request.kind]}</Badge>
        <h2 id={titleId} className="min-w-0 flex-1 text-ui font-semibold wrap-anywhere">
          {requestTitle(request)}
        </h2>
        <OthersWaiting session={session} busy={busy} />
      </div>
      {body}
    </section>
  );
}
