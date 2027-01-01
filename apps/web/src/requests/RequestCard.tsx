import { CheckboxGroup } from "@base-ui/react/checkbox-group";
import {
  errorCode,
  maxSecretBytes,
  mcpSecretSchema,
  minSecretLength,
  folderApprovalsFeature,
  sayInsteadFeature,
} from "@whaleshark/protocol";
import {
  BellDot,
  Clock,
  Download,
  Eye,
  EyeOff,
  FilePen,
  FileText,
  KeyRound,
  MessageSquare,
  MessageCircleQuestionMark,
  ShieldCheck,
  SquareTerminal,
  Wrench,
} from "lucide-react";
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  activeRecording,
  DictatedField,
  readyFiles,
  blockedBy,
  finishBeforeSend,
  focusComposer,
  machineOf,
  type Draft,
} from "../composer";
import { AgentToolsTerms } from "../devices";
import { DiffView, lineCounts, type FileChange } from "../diff";
import { RunsOnHub } from "../hub";
import {
  hasFeature,
  ready,
  sentenceOf,
  useConnection,
  useSource,
  type AgentCapabilities,
  type Failure,
  type Outcome,
  ConversationSession,
  type Session,
} from "../sessions";
import { LockedLine, useAnswerLock } from "../ui/AnswerLock";
import { Button, type ButtonVariant } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { count } from "../ui/count";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { useKeepInPlace } from "../ui/keep-in-place";
import { CardActions, NeedsYouCard } from "../ui/NeedsYouCard";
import { RadioGroup } from "../ui/RadioGroup";
import { Revealed } from "../ui/Revealed";
import { Select } from "../ui/Select";
import { namedInputs } from "./inputs";
import { countedButton, saysReach, scopesOf, type Scope } from "./reach";
import {
  filesKind,
  filesNamed,
  sharedScopes,
  togetherTitle,
  type PlacedApproval,
} from "./together";
import { ChoiceRows, markChoice, WriteRow } from "./ChoiceRows";
import { MessageAsked, MessageTitle } from "./MessageAsk";
import { answeredAt } from "./answered";
import { useAnswerCapabilities } from "./answer-files";
import { useOfferToBox } from "./box-answer";
import { useIsInProject } from "./in-project";
import { hasSettled, settleTime, useShownAt } from "./settle";
import { answeringOf, type Answering, showAnswering } from "./answering";
import {
  agentWords,
  arrivalWords,
  carefulFirst,
  choiceLabel,
  questionBody,
  questionTitle,
  requestGist,
  requestTitle,
  shownHunks,
  type Answer,
  type ApprovalChoice,
  type ApprovalDetails,
  type Question,
  type QuestionDetails,
  type RequestDetails,
  type RequestSummary,
  type SecretDetails,
  type TrustDetails,
} from "./model";

interface Reply {
  /** With `leavesWords` the answer is not what the person wrote, which is kept. */
  send: (button: string, answer: Answer, leavesWords?: boolean) => void;
  /** Answers several requests. When `inOrder`, the last only once the others are answered. */
  sendEach: (button: string, answers: readonly Answered[], inOrder?: boolean) => void;
  busy: boolean;
  sending: string | null;
  /** Whether the card has been in sight long enough to answer. */
  settled: () => boolean;
}

interface Answered {
  request: string;
  answer: Answer;
}

interface AskedProps<T> {
  details: T;
  reply: Reply;
  parts: Parts;
}

/** Lays out what is asked and the buttons under it. `foot` stays in sight above the buttons. */
type Parts = (body: ReactNode, actions?: ReactNode, foot?: ReactNode) => ReactNode;

function AnswerButton({
  reply,
  name,
  variant = "default",
  disabled = false,
  onClick,
  children,
}: {
  reply: Reply;
  name: string;
  variant?: ButtonVariant;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  const sending = reply.sending === name;
  return (
    <Button
      variant={variant}
      disabled={reply.busy || disabled}
      focusableWhenDisabled
      aria-busy={reply.sending !== null || undefined}
      icon={sending ? <Clock aria-hidden data-pending /> : null}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

const kindIcons = {
  approval: <SquareTerminal />,
  question: <MessageCircleQuestionMark />,
  secret: <KeyRound />,
  trust: <ShieldCheck />,
  unknown: <BellDot />,
};

const subjectIcons = { command: <SquareTerminal />, edit: <FilePen />, tool: <Wrench /> };

const filesIcons = { reads: <FileText />, edits: <FilePen /> };

function iconOf(details: RequestDetails | null, kind: RequestSummary["kind"]) {
  if (details?.kind === "approval" && details.installs) return <Download />;
  if (details?.kind === "approval" && details.message) return <MessageSquare />;
  return details?.kind === "approval" ? subjectIcons[details.subject.kind] : kindIcons[kind];
}

const codeBox =
  "rounded-row bg-control px-3 py-2 font-code text-code whitespace-pre-wrap text-primary wrap-anywhere";

function FileDiff({ change: given, before }: { change: FileChange; before?: ReactNode }) {
  const change: FileChange = given.binary ? given : { ...given, hunks: shownHunks(given.hunks) };
  const counts = !change.binary && change.hunks.length > 0 ? lineCounts(change.hunks) : null;
  const path = change.change === "renamed" ? `${change.oldPath} → ${change.path}` : change.path;
  return (
    <div className="min-w-0 overflow-hidden rounded-row bg-control">
      <div className="flex min-h-8 min-w-0 items-center gap-2 bg-control px-3 py-1">
        {before}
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

function ApprovalAsked({
  subject,
  before,
  exactInput,
}: {
  subject: ApprovalDetails["subject"];
  exactInput?: boolean;
  /** Shown before the name of the first file of an edit. */
  before?: ReactNode;
}) {
  switch (subject.kind) {
    case "command":
      return (
        <pre className={codeBox}>
          <Revealed text={subject.command} />
        </pre>
      );
    case "edit":
      return (
        <>
          {subject.changes.map((change, index) => (
            <FileDiff
              key={`${index}:${change.path}`}
              change={change}
              before={index === 0 ? before : undefined}
            />
          ))}
          {subject.changesOmitted ? (
            <p className="text-small text-muted">
              {count(subject.changesOmitted)} more{" "}
              {subject.changesOmitted === 1 ? "change" : "changes"} not shown
            </p>
          ) : null}
        </>
      );
    case "tool":
      return (
        <>
          <p className="font-medium wrap-anywhere">
            <Revealed text={subject.name} />
          </p>
          <RunsOnHub tool={subject.name} />
          {subject.input === null ? null : exactInput ? (
            inputSays(subject.input)
          ) : (
            <ToolInput input={subject.input} />
          )}
        </>
      );
  }
}

const inputSays = (input: string) => (
  <pre className={codeBox}>
    <Revealed text={input} />
  </pre>
);

function ToolInput({ input }: { input: string }) {
  const inputs = useMemo(() => namedInputs(input), [input]);
  if (inputs === null) return inputSays(input);
  if (inputs.length === 0) return null;
  return (
    <>
      <dl className="flex min-w-0 flex-col gap-2">
        {inputs.map(({ name, value, main }, index) => (
          <div key={index} className="min-w-0">
            <dt className="text-small text-muted wrap-anywhere">
              <Revealed text={name} />
            </dt>
            <dd className={main ? "mt-1" : "whitespace-pre-wrap wrap-anywhere"}>
              {main ? inputSays(value) : <Revealed text={value} />}
            </dd>
          </div>
        ))}
      </dl>
      <details>
        <summary className="w-fit cursor-pointer text-small text-muted">Details</summary>
        <div className="mt-1">{inputSays(input)}</div>
      </details>
    </>
  );
}

/** Whether the server takes what to do instead with a refusal, as it said when last connected. */
function useSaysInstead() {
  const status = useConnection();
  const known = useRef(false);
  if (status.source === "sample") known.current = true;
  else if (status.state.state === "connected")
    known.current = status.state.features.includes(sayInsteadFeature);
  return known.current;
}

function ReachLine({
  scopes,
  words,
  disabled,
  onChange,
}: {
  scopes: ReadonlyArray<Pick<Scope, "words">>;
  words: string;
  disabled: boolean;
  onChange: (words: string) => void;
}) {
  if (scopes.length === 1)
    return (
      <p className="text-muted whitespace-pre-wrap wrap-anywhere">
        <Revealed text={words} />
      </p>
    );
  return (
    <div className="-ml-3.5 w-fit max-w-full [--control:transparent]">
      <Select
        aria-label="How far this reaches"
        wrap
        items={scopes.map(({ words }) => ({ value: words, label: words }))}
        value={words}
        onValueChange={onChange}
        disabled={disabled}
      />
    </div>
  );
}

function ApprovalAsk({
  details,
  reply,
  parts,
  session,
  answering,
  instead,
}: AskedProps<ApprovalDetails> & {
  session: Session;
  answering: Answering;
  /** What to do instead, or null when the server does not take it. */
  instead: Draft | null;
}) {
  const { careful, lasting, usual } = carefulFirst(details.choices);
  const folder = hasFeature(useConnection(), folderApprovalsFeature)
    ? details.folderChoice
    : undefined;
  const scopes = scopesOf(details, folder);
  const scope =
    scopes && (scopes.find(({ words }) => words === answering.read().scope) ?? scopes[0]!);
  const writing = isWriting(instead);
  const words = agentWords(details);
  const reason = details.reason ? (
    <p className="text-small whitespace-pre-line text-muted wrap-anywhere">
      <Revealed text={details.reason} />
    </p>
  ) : null;
  const { message } = details;
  const reasonLast = details.subject.kind === "command" || !!message;
  const button = (variant: ButtonVariant, says?: string) => (choice: ApprovalChoice) => (
    <AnswerButton
      key={choice.id}
      reply={reply}
      name={`choice:${choice.id}`}
      variant={variant}
      onClick={() => reply.send(`choice:${choice.id}`, { kind: "approval", choice: choice.id })}
    >
      {says ?? choiceLabel(choice, details.choices)}
    </AnswerButton>
  );
  const refuse = () => {
    if (!instead || reply.busy) return;
    finishBeforeSend(instead, session.agent, () => {
      const text = instead.read().text.trim();
      if (text) reply.send("instead", { kind: "approval", choice: careful[0]!.id, instead: text });
    });
  };
  return parts(
    <>
      {folder && scope?.choice === folder && (
        <div className="flex flex-col gap-1 text-small wrap-anywhere">
          <p>For this agent in this folder, including future sessions</p>
          <pre className={codeBox}>
            <Revealed text={folder.path} />
          </pre>
          <p className="whitespace-pre-wrap font-medium">
            <Revealed text={folder.words} />
          </p>
        </div>
      )}
      {words ? (
        <p className="text-muted wrap-anywhere">
          <Revealed text={words} />
        </p>
      ) : null}
      {reasonLast ? null : reason}
      {message ? (
        <MessageAsked details={details} />
      ) : (
        <ApprovalAsked
          subject={details.subject}
          exactInput={
            !!folder || details.choices.some((choice) => choice.reach === "session" && choice.words)
          }
        />
      )}
      {reasonLast ? reason : null}
    </>,
    writing ? (
      <AnswerButton reply={reply} name="instead" variant="primary" onClick={refuse}>
        Send
      </AnswerButton>
    ) : scope ? (
      <>
        {careful.map(button("quiet"))}
        {button("primary", scope.button)(scope.choice)}
      </>
    ) : (
      <>
        {careful.map(button("quiet"))}
        {lasting.map(button("default"))}
        {button("primary")(usual)}
      </>
    ),
    <>
      {details.more === undefined ? null : (
        <p className="wrap-anywhere">
          <Revealed text={details.more} />
        </p>
      )}
      {scopes && scope && saysReach(scopes) && !writing ? (
        <ReachLine
          scopes={scopes}
          words={scope.words}
          disabled={reply.busy}
          onChange={(words) => answering.update({ scope: words })}
        />
      ) : null}
      <InsteadField
        draft={instead}
        session={session.id}
        disabled={reply.busy}
        answering={answering}
        onEnter={refuse}
      />
    </>,
  );
}

/** Asks for tools whose terms the person accepts with the answer. */
function ToolsAsk({ details, reply, parts }: AskedProps<ApprovalDetails>) {
  const { careful, usual } = carefulFirst(details.choices);
  const send = (choice: ApprovalChoice) => () =>
    reply.send(`choice:${choice.id}`, { kind: "approval", choice: choice.id });
  return parts(
    <>
      {details.reason && (
        <p className="text-muted wrap-anywhere">
          <Revealed text={details.reason} />
        </p>
      )}
      <AgentToolsTerms where={details.more} canAccept={!reply.busy} accept={send(usual)} />
    </>,
    <>
      {careful.map((choice) => (
        <AnswerButton
          key={choice.id}
          reply={reply}
          name={`choice:${choice.id}`}
          variant="quiet"
          onClick={send(choice)}
        >
          {choiceLabel(choice, details.choices)}
        </AnswerButton>
      ))}
      <AnswerButton
        reply={reply}
        name={`choice:${usual.id}`}
        variant="primary"
        onClick={send(usual)}
      >
        {choiceLabel(usual, details.choices)}
      </AnswerButton>
    </>,
  );
}

const isWriting = (instead: Draft | null) =>
  !!instead && (instead.read().text.trim() !== "" || !!activeRecording(instead));

function InsteadField({
  draft,
  session,
  disabled,
  answering,
  onEnter,
}: {
  draft: Draft | null;
  session: string;
  disabled: boolean;
  answering: Answering;
  onEnter: () => void;
}) {
  if (!draft) return null;
  return (
    <DictatedField
      draft={draft}
      session={session}
      label="What to do instead"
      placeholder="Or say what to do instead"
      disabled={disabled}
      onEnter={() => {
        if (isWriting(draft)) onEnter();
      }}
      onOpen={() => answering.update({ open: true })}
    />
  );
}

function FileRequest({
  asked: { request, details },
  allowed,
  disabled,
  reason,
  onChange,
}: {
  asked: PlacedApproval;
  allowed: boolean;
  disabled: boolean;
  /** Why the agent asks, unless all of the requests say the same. */
  reason: string | null;
  onChange: (allowed: boolean) => void;
}) {
  const { name, folder } = filesNamed(details);
  const input = details.subject.kind === "tool" ? details.subject.input : null;
  const tick = { checked: allowed, disabled, onCheckedChange: onChange };
  const one = details.subject.kind === "edit" && details.subject.changes.length === 1;
  return (
    <li tabIndex={-1} data-request={request} className="flex min-w-0 flex-col gap-1 py-1.5">
      {one ? null : (
        <Checkbox
          {...tick}
          label={<Revealed text={name} />}
          description={folder ? <Revealed text={folder} /> : null}
          className="w-fit max-w-full"
        />
      )}
      {details.reads === undefined ? (
        <ApprovalAsked
          subject={details.subject}
          before={one ? <Checkbox {...tick} aria-label={`Allow ${name}`} /> : undefined}
        />
      ) : input !== null && !namesOnly(input, details.reads) ? (
        inputSays(input)
      ) : null}
      {reason ? (
        <p className="text-small whitespace-pre-line text-muted wrap-anywhere">
          <Revealed text={reason} />
        </p>
      ) : null}
    </li>
  );
}

/** Whether the input of a read says no more than the name of its file. */
const namesOnly = (input: string, file: string | undefined) =>
  [
    { file_path: file },
    { action: "read", resources: [file] },
    { action: "read", resources: [file], metadata: {} },
  ].some((plain) => input === JSON.stringify(plain));

/** Several requests about files, with a row for each. Those without a tick are refused. */
function TogetherAsk({
  asked,
  reply,
  parts,
  session,
  answering,
  instead,
}: Omit<AskedProps<never>, "details"> & {
  asked: readonly PlacedApproval[];
  session: Session;
  answering: Answering;
  instead: Draft | null;
}) {
  const { refused, scope: picked } = answering.read();
  const scopes = sharedScopes(asked.map(({ details }) => details));
  const scope = scopes.find(({ words }) => words === picked) ?? scopes[0]!;
  const allowed = asked.filter(({ request }) => !refused.has(request));
  const writing = isWriting(instead);
  const reasons = new Set(asked.map(({ details }) => details.reason));
  const shared = reasons.size === 1 ? asked[0]!.details.reason : null;
  const denied = (item: PlacedApproval, text?: string): Answered => ({
    request: item.request,
    answer: {
      kind: "approval",
      choice: carefulFirst(item.details.choices).careful[0]!.id,
      ...(text && { instead: text }),
    },
  });
  const answers = asked.map((item, at) =>
    refused.has(item.request)
      ? denied(item)
      : {
          request: item.request,
          answer: { kind: "approval" as const, choice: scope.choices[at]! },
        },
  );
  const refuse = () => {
    if (!instead || reply.busy) return;
    finishBeforeSend(instead, session.agent, () => {
      const text = instead.read().text.trim();
      if (!text) return;
      const last = asked.length - 1;
      const all = asked.map((item, at) => denied(item, at === last ? text : undefined));
      reply.sendEach("instead", all, true);
    });
  };
  return parts(
    <>
      {shared ? (
        <p className="text-small whitespace-pre-line text-muted wrap-anywhere">
          <Revealed text={shared} />
        </p>
      ) : null}
      <ul className="flex min-w-0 flex-col divide-y divide-line">
        {asked.map((item) => (
          <FileRequest
            key={item.request}
            asked={item}
            allowed={!refused.has(item.request)}
            disabled={reply.busy}
            reason={shared === null ? item.details.reason : null}
            onChange={(allowed) => {
              const next = new Set(answering.read().refused);
              if (allowed) next.delete(item.request);
              else next.add(item.request);
              answering.update({ refused: next });
            }}
          />
        ))}
      </ul>
    </>,
    writing ? (
      <AnswerButton reply={reply} name="instead" variant="primary" onClick={refuse}>
        Send
      </AnswerButton>
    ) : (
      <>
        <AnswerButton
          reply={reply}
          name="deny"
          variant="quiet"
          onClick={() =>
            reply.sendEach(
              "deny",
              asked.map((item) => denied(item)),
            )
          }
        >
          Deny
        </AnswerButton>
        <AnswerButton
          reply={reply}
          name="allow"
          variant="primary"
          disabled={allowed.length === 0}
          onClick={() => reply.sendEach("allow", answers)}
        >
          {countedButton(scope.button, allowed.length)}
        </AnswerButton>
      </>
    ),
    <>
      {(scopes.length > 1 || scope.lasts) && !writing ? (
        <ReachLine
          scopes={scopes}
          words={scope.words}
          disabled={reply.busy}
          onChange={(words) => answering.update({ scope: words })}
        />
      ) : null}
      <InsteadField
        draft={instead}
        session={session.id}
        disabled={reply.busy}
        answering={answering}
        onEnter={refuse}
      />
    </>,
  );
}

const numbered = (question: Question) =>
  !question.multiple && question.options.length > 0 && question.options.length <= 9;

function QuestionView({
  capabilities,
  question,
  chosen,
  field,
  session,
  disabled,
  onChoose,
  onEnter,
  onOpen,
}: {
  question: Question;
  capabilities: AgentCapabilities | undefined;
  chosen: readonly number[];
  field: Draft;
  session: string;
  disabled: boolean;
  onChoose: (options: readonly number[]) => void;
  onEnter: () => void;
  onOpen: () => void;
}) {
  const textId = useId();
  const options = question.options.map((option, index) => ({
    value: String(index),
    label: numbered(question) ? (
      <>
        <kbd aria-hidden className="mr-1.5 rounded-mark bg-fill-strong px-1 text-meta text-muted">
          {index + 1}
        </kbd>
        {option.label}
      </>
    ) : (
      option.label
    ),
    description: option.description,
  }));
  return (
    <div data-question="" className="flex min-w-0 flex-col gap-2.5">
      <p className="font-medium wrap-anywhere" title={question.header || undefined}>
        <span id={textId} className="whitespace-pre-wrap">
          {questionTitle(question)}
        </span>
        {question.multiple && question.minItems === undefined && question.maxItems === undefined ? (
          <span className="font-normal text-muted"> Choose any</span>
        ) : null}
      </p>
      {question.piDialog?.method === "confirm" && questionBody(question) && (
        <p className="whitespace-pre-wrap wrap-anywhere">
          <Revealed text={questionBody(question)} />
        </p>
      )}
      {options.length === 0 ? null : question.multiple ? (
        <CheckboxGroup
          aria-labelledby={textId}
          disabled={disabled}
          value={chosen.map(String)}
          onValueChange={(value) => onChoose(value.map(Number))}
          className="flex min-w-0 flex-col items-start gap-2.5 px-3"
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
          value={chosen.length > 0 ? String(chosen[0]) : null}
          onValueChange={(value) => onChoose([Number(value)])}
          className="px-3"
        />
      )}
      {question.written ? (
        <DictatedField
          draft={field}
          session={session}
          capabilities={capabilities}
          label="Your answer"
          describedBy={textId}
          placeholder={
            question.piDialog?.placeholder ??
            (options.length && !question.piDialog ? "Or write your own answer" : "Your answer")
          }
          disabled={disabled}
          onEnter={onEnter}
          onOpen={onOpen}
        />
      ) : null}
    </div>
  );
}

/** One question with one answer, where a press on a choice is the answer. */
function PressToAnswer({
  question,
  field,
  reply,
  parts,
  session,
  answering,
  capabilities,
  canSend,
  send,
  dismiss,
}: Omit<AskedProps<never>, "details"> & {
  question: Question;
  field: Draft;
  session: Session;
  answering: Answering;
  capabilities: AgentCapabilities | undefined;
  /** Whether what is written can be sent. */
  canSend: boolean;
  send: () => void;
  dismiss: ReactNode;
}) {
  const textId = useId();
  const keep = useKeepInPlace();
  const box = useRef<HTMLDivElement>(null);
  const [isOpened, setOpened] = useState(false);
  const { options, written, header } = question;
  const text = questionTitle(question);
  const writes =
    written && (isOpened || field.occupied || options.length === 0 || !!question.piDialog);
  useLayoutEffect(() => {
    if (isOpened) box.current?.querySelector("textarea")?.focus({ preventScroll: true });
  }, [isOpened]);
  const names = options.map((_, index) => `option:${index}`);
  const sending = names.indexOf(reply.sending ?? "");
  return parts(
    <>
      <p id={textId} className="font-medium wrap-anywhere" title={header || undefined}>
        <Revealed text={text} />
      </p>
      {question.piDialog?.method === "confirm" && questionBody(question) && (
        <p className="whitespace-pre-wrap wrap-anywhere">
          <Revealed text={questionBody(question)} />
        </p>
      )}
      {options.length > 0 && (
        <ChoiceRows
          choices={options}
          label={text}
          sending={sending < 0 ? null : sending}
          isOff={reply.busy}
          onChoose={(index) =>
            reply.send(
              names[index]!,
              { kind: "question", answers: [{ chosen: [options[index]!.label], written: null }] },
              true,
            )
          }
          after={
            written &&
            !writes && (
              <WriteRow isOff={reply.busy} onOpen={() => keep(() => setOpened(true))}>
                Write another answer
              </WriteRow>
            )
          }
        />
      )}
    </>,
    (dismiss || writes) && (
      <>
        {dismiss}
        {writes && (
          <AnswerButton
            reply={reply}
            name="send"
            variant="primary"
            disabled={!canSend}
            onClick={send}
          >
            Send
          </AnswerButton>
        )}
      </>
    ),
    writes && (
      <div ref={box}>
        <DictatedField
          draft={field}
          session={session.id}
          capabilities={capabilities}
          label="Your answer"
          describedBy={textId}
          placeholder={question.piDialog?.placeholder ?? "Your answer"}
          disabled={reply.busy}
          onEnter={send}
          onOpen={() => answering.update({ open: true })}
        />
      </div>
    ),
  );
}

function writtenAnswer(question: Question, text: string) {
  if (!text.trim()) return null;
  if (question.piDialog?.method !== "editor") return text;
  const endings = questionBody(question).match(/\r\n?|\n/g);
  if (!endings) return text;
  let line = 0;
  return text.replace(/\r\n?|\n/g, () => endings[line++] ?? endings[0]!);
}

function QuestionAsk({
  details: { questions },
  reply,
  parts,
  session,
  answering,
  fields,
  isInChat,
  pressAnswers,
}: AskedProps<QuestionDetails> & {
  session: Session;
  answering: Answering;
  fields: readonly Draft[];
  isInChat: boolean;
  /** Whether one press on a choice is the answer. */
  pressAnswers: boolean;
}) {
  const { chosen } = answering.read();
  const capabilities = useAnswerCapabilities(session.agent);
  const blocked = () =>
    fields.some((field) => {
      const { chips } = field.read();
      return chips.length && (!capabilities || blockedBy(chips, capabilities));
    });
  const complete =
    !blocked() &&
    questions.every((question, index) => isAnswered(question, chosen[index], fields[index]!, true));
  const send = () => {
    if (!complete || reply.busy) return;
    const deliver = () => {
      const { chosen } = answering.read();
      if (
        blocked() ||
        !questions.every((question, index) => isAnswered(question, chosen[index], fields[index]!))
      )
        return;
      const answers = questions.map((question, index) => {
        const { text, chips } = fields[index]!.read();
        const attachments = readyFiles(chips);
        return {
          chosen: (chosen[index] ?? []).map((option) => question.options[option]!.label),
          ...(attachments.length && { attachments }),
          written: writtenAnswer(question, text),
        };
      });
      reply.send("send", { kind: "question", answers });
    };
    const deliverOnceWritten = () => {
      const recording = fields.find(activeRecording);
      if (recording) finishBeforeSend(recording, session.agent, deliverOnceWritten);
      else deliver();
    };
    deliverOnceWritten();
  };
  const dismiss = !isInChat && (
    <AnswerButton
      reply={reply}
      name="dismiss"
      variant="quiet"
      onClick={() => reply.send("dismiss", { kind: "question", answers: null })}
    >
      Dismiss
    </AnswerButton>
  );
  if (pressAnswers) {
    const [question] = questions;
    const [field] = fields as [Draft];
    const canSend = complete && isAnswered(question, undefined, field, true);
    return (
      <PressToAnswer
        {...{ question, field, reply, parts, session, answering, capabilities, canSend, dismiss }}
        send={() => canSend && send()}
      />
    );
  }
  return parts(
    <div className="flex min-w-0 flex-col gap-5 [--border-strong:var(--text-muted)] [--control:light-dark(var(--bg-sheet),var(--bg-fill-strong))]">
      {questions.map((question, index) => (
        <QuestionView
          capabilities={capabilities}
          key={index}
          question={question}
          chosen={chosen[index] ?? []}
          field={fields[index]!}
          session={session.id}
          disabled={reply.busy}
          onChoose={(options) => answering.choose(question, index, options)}
          onEnter={send}
          onOpen={() => answering.update({ open: true })}
        />
      ))}
    </div>,
    <>
      {dismiss}
      <AnswerButton reply={reply} name="send" variant="primary" disabled={!complete} onClick={send}>
        {isInChat ? "Send" : questions.length === 1 ? "Send answer" : "Send answers"}
      </AnswerButton>
    </>,
  );
}

const isOnePress = (questions: readonly Question[]) =>
  questions.length === 1 && !questions[0]!.multiple;

function isAnswered(
  question: Question,
  chosen: readonly number[] | undefined,
  field: Draft,
  includeRecording = false,
) {
  const { text, chips } = field.read();
  const written =
    text.trim() !== "" ||
    readyFiles(chips).length > 0 ||
    (includeRecording && !!activeRecording(field));
  const count = (chosen?.length ?? 0) + Number(written);
  return (
    count >= Math.max(1, question.minItems ?? 1) &&
    (question.maxItems === undefined || count <= question.maxItems)
  );
}

function checkSecret(value: string, notice = "") {
  if (value.includes("\0"))
    return {
      ready: false,
      message:
        "The secret contains a hidden null character. Clear the field and type the secret again.",
    };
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

function SecretAsk({ details, reply, parts, open }: AskedProps<SecretDetails> & { open: boolean }) {
  const field = useRef<HTMLInputElement>(null);
  const feedback = useId();
  const validate = (value: string, notice = "") => {
    const checked = checkSecret(value, notice);
    return checked.ready && details.mcp && !mcpSecretSchema.safeParse(value).success
      ? { ready: false, message: "Use a single line without control characters" }
      : checked;
  };
  const [check, setCheck] = useState(() => checkSecret(""));
  const [shown, setShown] = useState(false);
  const [fieldKey, setFieldKey] = useState(0);
  useLayoutEffect(() => {
    const input = field.current!;
    return () => clearSecret(input);
  }, [fieldKey]);

  function forget() {
    clearSecret(field.current!);
    // Chromium keeps Undo and Redo on the input even after its value is cleared.
    setFieldKey((key) => key + 1);
    setCheck(checkSecret(""));
    setShown(false);
  }
  const wasOpen = useRef(open);
  useLayoutEffect(() => {
    if (wasOpen.current && !open) forget();
    wasOpen.current = open;
  }, [open]);

  function insert(input: HTMLInputElement, text: string) {
    if (reply.busy || !text) return;
    let end = text.length;
    while (end && (text[end - 1] === "\n" || text[end - 1] === "\r")) end--;
    const line = text.slice(0, end);
    if (/[\r\n]/.test(line)) {
      setCheck({
        ...validate(input.value),
        message: "A secret of several lines cannot be given here",
      });
      return;
    }
    const start = input.selectionStart!;
    input.value = input.value.slice(0, start) + line + input.value.slice(input.selectionEnd!);
    input.setSelectionRange(start + line.length, start + line.length);
    setCheck(
      validate(input.value, end < text.length ? "The line break at the end was left out" : ""),
    );
  }

  function submit(provide: boolean) {
    const input = field.current!;
    if (reply.busy || !reply.settled()) return;
    if (provide && !validate(input.value).ready) return;
    const value = provide ? input.value : null;
    forget();
    reply.send(provide ? "provide" : "decline", { kind: "secret", value });
  }
  return parts(
    <>
      <div className="flex flex-col gap-0.5 wrap-anywhere">
        <p>
          {details.mcp ? (
            "This computer saves the key privately. The agent never receives it."
          ) : (
            <Revealed text={details.what} />
          )}
        </p>
        {details.why ? (
          <p className="text-small text-muted">
            <Revealed text={details.why} />
          </p>
        ) : null}
      </div>
      <div className="flex items-center gap-1">
        <Input
          key={fieldKey}
          type={shown ? "text" : "password"}
          aria-label={details.mcp?.variable ?? details.what}
          ref={field}
          disabled={reply.busy}
          aria-describedby={feedback}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          onChange={(event) => setCheck(validate(event.currentTarget.value))}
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
          disabled={reply.busy}
          focusableWhenDisabled
          onClick={() => setShown((value) => !value)}
        />
      </div>
      <p id={feedback} role="status" className="text-small text-muted empty:hidden">
        {check.message}
      </p>
    </>,
    <>
      <AnswerButton reply={reply} name="decline" variant="quiet" onClick={() => submit(false)}>
        Decline
      </AnswerButton>
      <AnswerButton
        reply={reply}
        name="provide"
        variant="primary"
        disabled={!check.ready}
        onClick={() => submit(true)}
      >
        {details.mcp ? "Save key" : "Provide"}
      </AnswerButton>
    </>,
  );
}

function TrustAsk({ details, reply, parts }: AskedProps<TrustDetails>) {
  return parts(
    <>
      <p className={codeBox}>
        <Revealed text={details.folder} />
      </p>
      {details.why ? <p className="text-small text-muted wrap-anywhere">{details.why}</p> : null}
    </>,
    <>
      <AnswerButton
        reply={reply}
        name="distrust"
        variant="quiet"
        onClick={() => reply.send("distrust", { kind: "trust", trusted: false })}
      >
        Don't trust
      </AnswerButton>
      <AnswerButton
        reply={reply}
        name="trust"
        variant="primary"
        onClick={() => reply.send("trust", { kind: "trust", trusted: true })}
      >
        Trust
      </AnswerButton>
    </>,
  );
}

type Loaded =
  | { key: string; status: "failed"; message: string }
  | { key: string; status: "loaded"; request: RequestDetails };

/** The details of a request: those the conversation holds, or else those the server gives. */
function useRequestDetails(
  session: string,
  { id, seq }: RequestSummary,
  known: RequestDetails | undefined,
) {
  const source = useSource();
  const connection = useConnection();
  const key = JSON.stringify([source.routeKey, machineOf(connection), session, id, seq]);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);
  const missing = !known;
  const connected = ready(connection);
  useEffect(() => {
    if (!missing || !connected) return;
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
  }, [source, session, id, key, attempt, missing, connected]);
  const retry = useCallback(() => {
    setLoaded(null);
    setAttempt((count) => count + 1);
  }, []);
  const held = loaded?.key === key ? loaded : null;
  return {
    key,
    details: known ?? (held?.status === "loaded" ? held.request : null),
    failure: held?.status === "failed" ? held.message : null,
    retry,
    connected,
  };
}

function LoadingLine({ failure, onRetry }: { failure: string | null; onRetry: () => void }) {
  const line = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={line}
      role="status"
      tabIndex={-1}
      className="flex flex-wrap items-center gap-2 text-small outline-none"
    >
      {failure === null ? (
        <span className="text-muted">Loading the request…</span>
      ) : (
        <>
          <span className="min-w-0 text-error wrap-anywhere">{failure}</span>
          <Button
            onClick={() => {
              onRetry();
              line.current?.focus();
            }}
          >
            Try again
          </Button>
        </>
      )}
    </div>
  );
}

/**
 * Moves the focus to the message box when what held it in the card goes away: to that of the
 * conversation around the card, else to that of the session that asked.
 */
function useFocusAfter(asking: string) {
  const session = useContext(ConversationSession) ?? asking;
  const root = useRef<HTMLElement>(null);
  const hadFocus = useRef(false);
  const shown = useRef(session);
  shown.current = session;
  useLayoutEffect(() => {
    const element = root.current;
    return () => {
      if (element?.contains(document.activeElement)) focusComposer(shown.current);
    };
  }, []);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (hadFocus.current && (!active || active === document.body)) {
      hadFocus.current = false;
      focusComposer(session);
    }
  });
  return {
    ref: root,
    onFocus: () => {
      hadFocus.current = true;
    },
    onBlur: (event: React.FocusEvent<HTMLElement>) => {
      const next = event.relatedTarget;
      // A focused element that is removed loses focus to nothing: that is kept as focus
      // still in the card, so it can move to the message box.
      if (next === null && !(event.target as Node).isConnected) return;
      hadFocus.current = next instanceof Node && event.currentTarget.contains(next);
    },
  };
}

const alone: readonly PlacedApproval[] = [];

/**
 * Sends the answers and says which were taken: a request that has ended needs none. What is written
 * goes with the last answer, so `wordsTaken` is whether the server took that one.
 */
async function answerEach(
  answers: readonly Answered[],
  inOrder: boolean,
  send: (answered: Answered) => Promise<Outcome<void>>,
) {
  const taken: string[] = [];
  let failure: Failure | null = null;
  let wordsTaken = false;
  const give = async (some: readonly Answered[]) => {
    await Promise.all(
      some.map(async (answered) => {
        const outcome = await send(answered);
        if (answered === answers.at(-1)) wordsTaken = outcome.ok;
        if (outcome.ok || outcome.failure.code === errorCode.requestClosed)
          taken.push(answered.request);
        else failure ??= outcome.failure;
      }),
    );
  };
  const last = inOrder ? answers.length - 1 : answers.length;
  await give(answers.slice(0, last));
  if (!failure) await give(answers.slice(last));
  return { taken, failure: failure as Failure | null, wordsTaken: wordsTaken && !failure };
}

/** Brings a row that joins an open card into sight, and says when no row is that new any more. */
function useArrivals(
  answering: Answering,
  asked: ReadonlyArray<Pick<PlacedApproval, "request" | "seq">>,
) {
  const body = useRef<HTMLDivElement>(null);
  const seen = useRef<ReadonlySet<string>>(new Set());
  const arrivedAt = useRef(-settleTime);
  useLayoutEffect(() => {
    const { current: before } = seen;
    seen.current = new Set(asked.map(({ request }) => request));
    answering.add(asked.map(({ request: id, seq }) => ({ id, seq })));
    const newest = asked.findLast(({ request }) => !before.has(request));
    if (!newest || asked.length === 1) return;
    arrivedAt.current = performance.now();
    const scroller = body.current;
    const row = scroller?.querySelector(`[data-request="${CSS.escape(newest.request)}"]`);
    if (before.size === 0 || !scroller || !row) return;
    const below = row.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom;
    if (below > 0) scroller.scrollTop += below;
  }, [answering, asked]);
  const settled = () => performance.now() - arrivedAt.current >= settleTime;
  return { body, settled };
}

/** Shows on the card that the focus is on the group around it. */
export const chatCardFocus = "outline-offset-2 outline-accent group-focus-visible/card:outline-2";

/** How a request stands in the chat of the project that it belongs to. */
export interface InChat {
  /** Whether the card has stood still long enough to be answered. */
  settled: () => boolean;
  /** The buttons that do not answer. */
  beside: ReactNode;
  onRead: (details: RequestDetails) => void;
  /** Gets what the keys do that were pressed in the card. */
  keys: RefObject<((event: KeyboardEvent<HTMLElement>) => void) | null>;
}

export function RequestCard({
  chat,
  session,
  request: summary,
  known,
  waiting = alone,
  row,
  reveal,
  nextRequest,
  isAlone = false,
}: {
  /** Draws it for the chat of a project, without its name, and one press answers it. */
  chat?: InChat;
  nextRequest?: ReactNode;
  /** Whether it stands above the message box and nothing else waits there. */
  isAlone?: boolean;
  reveal?: { id: string } | null;
  session: Session;
  request: RequestSummary;
  /** Its details, when the conversation holds them. */
  known?: RequestDetails;
  /** The requests asked as one with this, itself among them. None when it is asked alone. */
  waiting?: readonly PlacedApproval[];
  /** Draws it as a row of a page instead of a card. */
  row?: { detail: ReactNode };
}) {
  const { id, seq, kind } = summary;
  const source = useSource();
  const keep = useKeepInPlace();
  const focus = useFocusAfter(session.id);
  const { details, failure, retry, connected } = useRequestDetails(session.id, summary, known);
  const place = JSON.stringify([source.routeKey, machineOf(useConnection()), session.id]);
  const answering = useMemo(
    () => answeringOf(source, place, session.id, { id, seq }),
    [source, place, session.id, id, seq],
  );
  const state = useSyncExternalStore(answering.subscribe, answering.read);
  useLayoutEffect(() => showAnswering(source, place, answering), [source, place, answering]);
  useOfferToBox(place, answering, details, isAlone);
  const root = focus.ref;
  const shown = useRef<typeof reveal>(null);
  useLayoutEffect(() => {
    if (!reveal || shown.current === reveal) return;
    if (!state.open) {
      answering.update({ open: true });
      return;
    }
    shown.current = reveal;
    const card = root.current;
    if (!card) return;
    card.scrollTop = 0;
    const file = card.querySelector<HTMLElement>(`[data-request="${CSS.escape(reveal.id)}"]`);
    const body = card.querySelector<HTMLElement>("[data-card-body]");
    if (file && body)
      body.scrollTop += file.getBoundingClientRect().top - body.getBoundingClientRect().top;
    (file ?? card).focus({ preventScroll: true });
  }, [answering, reveal, root, state.open]);
  const left = answering.asked(waiting);
  const asked = left.length ? left : waiting;
  const several = asked.length > 1 || state.taken.size > 0 ? asked : alone;
  const { body: bodyRef, settled: haveSettled } = useArrivals(
    answering,
    several.length ? several : [{ request: id, seq }],
  );
  const { open, chosen } = state;
  const [moreBelow, setMoreBelow] = useState(false);
  const folder = details?.kind === "approval" && details.folderChoice;
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body || !open || !folder) return;
    body.scrollTop = 0;
    const measure = () => setMoreBelow(body.scrollTop + body.clientHeight < body.scrollHeight - 1);
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(body);
    body.addEventListener("scroll", measure);
    return () => {
      observer?.disconnect();
      body.removeEventListener("scroll", measure);
    };
  }, [bodyRef, folder, open, state.scope]);
  const isInProject = useIsInProject(session);
  const pressAnswers =
    (!!chat || isInProject) && details?.kind === "question" && isOnePress(details.questions);
  const choicesAt = useShownAt(pressAnswers && open);
  const settled = () =>
    haveSettled() && (chat ? chat.settled() : !pressAnswers || hasSettled(choicesAt.current));
  const isLocked = useAnswerLock() !== null;
  const reply: Reply = {
    busy: state.busy || !connected || isLocked,
    sending: state.sending,
    settled,
    send(button, answer, leavesWords = false) {
      if (!details || isLocked || !settled()) return;
      if (answering.read().busy || !ready(source.getConnection())) return;
      answering.update({ busy: true, sending: button, failure: null });
      void source.answer(session.id, id, answer).then((outcome) => {
        const failure: Failure | null = outcome.ok ? null : outcome.failure;
        const busy = outcome.ok || failure?.code === errorCode.requestClosed;
        if (outcome.ok) answeredAt.note(place);
        const wordsTaken = outcome.ok && !leavesWords;
        answering.update({ busy, sending: null, failure, wordsTaken });
      });
    },
    sendEach(button, answers, inOrder = false) {
      if (isLocked || !settled() || answering.read().busy || !ready(source.getConnection())) return;
      answering.update({ busy: true, sending: button, failure: null });
      void answerEach(answers, inOrder, ({ request, answer }) =>
        source.answer(session.id, request, answer),
      ).then(({ taken, failure, wordsTaken }) => {
        if (failure === null) answeredAt.note(place);
        const all = new Set([...answering.read().taken, ...taken]);
        answering.update({
          busy: failure === null,
          sending: null,
          failure,
          wordsTaken,
          taken: all,
        });
      });
    },
  };

  const questions = details?.kind === "question" ? details.questions : [];
  const fields = questions.length ? answering.fieldsFor(questions) : [];
  const answered = questions.filter((question, index) => {
    const field = fields[index]!;
    return !blockedBy(field.read().chips) && isAnswered(question, chosen[index], field);
  }).length;
  const saysInstead = useSaysInstead();
  const instead = answering.insteadField();
  useLayoutEffect(() => {
    if (details)
      answering.restore(
        details.kind === "question" ? details.questions : [],
        details.kind === "approval" && !details.installs && saysInstead,
      );
  }, [answering, details, saysInstead]);
  const files = several.map(({ details }) => details);
  const gist = several.length
    ? files.map((file) => filesNamed(file).name).join(", ")
    : details && requestGist(details);
  const folded = answered && fields.length > 1 ? `${answered} of ${fields.length} answered` : gist;
  const wide =
    details?.kind === "question" ||
    (details?.kind === "approval" && details.subject.kind === "edit");

  const title = several.length
    ? togetherTitle(files)
    : details
      ? requestTitle(details, session.agentName)
      : !connected && session.state === "needs-you" && session.request.id === id
        ? sentenceOf(session).text
        : arrivalWords[kind];

  const message = details?.kind === "approval" ? details.message : undefined;
  const shownTitle = message ? (
    <MessageTitle title={title} machine={session.machine} to={message} />
  ) : (
    <Revealed text={title} />
  );

  const onRead = chat?.onRead;
  useEffect(() => {
    if (details) onRead?.(details);
  }, [details, onRead]);

  const parts: Parts = (body, actions, foot) => (
    <>
      <div
        ref={bodyRef}
        data-card-body
        className={cx(
          "-mx-1 flex max-h-[max(--spacing(24),45cqh)] min-w-0 flex-col gap-2 overflow-y-auto px-1 py-0.5",
          wide && "[contain:inline-size]",
          reveal !== undefined && "min-h-14",
        )}
      >
        {body}
      </div>
      {folder && moreBelow && <p className="text-small text-muted">Scroll for more ↓</p>}
      {foot}
      <LockedLine />
      <p role="alert" className="text-small text-error wrap-anywhere empty:hidden">
        {state.failure?.message}
      </p>
      {actions || chat ? (
        <CardActions>
          {chat && (
            <div
              className={cx(
                "flex min-w-0 flex-wrap items-center gap-1 self-center",
                !!actions && "mr-auto -ml-3",
              )}
            >
              {chat.beside}
            </div>
          )}
          {chat && actions ? (
            <div className="flex min-w-0 flex-wrap justify-end gap-2">{actions}</div>
          ) : (
            actions
          )}
        </CardActions>
      ) : null}
    </>
  );

  const chooseByKey = (event: KeyboardEvent<HTMLElement>) => {
    if (
      !open ||
      reply.busy ||
      details?.kind !== "question" ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      !/^[1-9]$/.test(event.key)
    )
      return;
    const target = event.target;
    if (
      !(target instanceof HTMLElement) ||
      (!event.altKey &&
        target.closest("input, textarea, select, [contenteditable], [role=textbox]"))
    )
      return;
    const section = target.closest("[data-question]");
    const index = section
      ? [...event.currentTarget.querySelectorAll("[data-question]")].indexOf(section)
      : details.questions.findIndex(numbered);
    const question = details.questions[index];
    const option = Number(event.key) - 1;
    if (
      !question ||
      !question.options[option] ||
      (event.altKey
        ? !question.piDialog || !event.currentTarget.contains(target)
        : !numbered(question))
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    answering.choose(question, index, [option]);
  };
  const keys = chat?.keys;
  useLayoutEffect(() => {
    if (!keys) return;
    keys.current = details?.kind === "question" && !pressAnswers ? chooseByKey : null;
  });
  const icon = several.length ? filesIcons[filesKind(files[0]!)!] : iconOf(details, kind);
  const content = several.length ? (
    <TogetherAsk
      asked={several}
      reply={reply}
      parts={parts}
      session={session}
      answering={answering}
      instead={saysInstead ? instead : null}
    />
  ) : details === null ? (
    connected ? (
      parts(<LoadingLine failure={failure} onRetry={retry} />)
    ) : chat ? (
      parts(<p className="text-muted">Waits for you</p>)
    ) : null
  ) : details.kind === "approval" && details.installs ? (
    <ToolsAsk details={details} reply={reply} parts={parts} />
  ) : details.kind === "approval" ? (
    <ApprovalAsk
      details={details}
      reply={reply}
      parts={parts}
      session={session}
      answering={answering}
      instead={saysInstead ? instead : null}
    />
  ) : details.kind === "question" ? (
    <QuestionAsk
      details={details}
      reply={reply}
      parts={parts}
      session={session}
      answering={answering}
      fields={fields}
      isInChat={!!chat}
      pressAnswers={pressAnswers}
    />
  ) : details.kind === "secret" ? (
    <SecretAsk key={String(connected)} details={details} reply={reply} parts={parts} open={open} />
  ) : (
    <TrustAsk details={details} reply={reply} parts={parts} />
  );
  if (chat)
    return (
      <div
        className={cx(
          "flex w-full min-w-0 flex-col gap-3 rounded-card border border-appr-border bg-fill px-4 py-3.5 text-ui",
          chatCardFocus,
          details?.kind === "approval" && details.subject.kind === "edit"
            ? "max-w-160"
            : "max-w-140",
        )}
      >
        {details && !pressAnswers && (
          <h3 className="flex min-w-0 items-start gap-2.5 font-semibold">
            <span className="flex h-5 shrink-0 items-center text-appr-badge-fg [&_svg]:size-4 [&_svg]:stroke-[1.75]">
              {icon}
            </span>
            <span className="min-w-0 wrap-anywhere">{shownTitle}</span>
          </h3>
        )}
        {content}
      </div>
    );
  return (
    <NeedsYouCard
      {...focus}
      row={row}
      tabIndex={-1}
      data-request-card={session.id}
      besideTitle={nextRequest}
      onKeyDown={(event) => {
        if (!pressAnswers) chooseByKey(event);
        else if (
          open &&
          !reply.busy &&
          !event.defaultPrevented &&
          event.target instanceof HTMLElement &&
          event.currentTarget.contains(event.target) &&
          details?.kind === "question" &&
          details.questions[0].piDialog &&
          event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey &&
          !event.nativeEvent.isComposing &&
          /^[1-9]$/.test(event.key)
        ) {
          const choice =
            event.currentTarget.querySelectorAll<HTMLElement>("[data-choice]")[
              Number(event.key) - 1
            ];
          if (choice) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) choice.click();
          }
        } else if (open) markChoice(event, event.currentTarget);
      }}
      icon={icon}
      title={shownTitle}
      titleWords={message && title}
      summary={folded && !open ? <Revealed text={folded} /> : null}
      open={open}
      onOpenChange={(next) => keep(() => answering.update({ open: next }))}
      className={cx(
        "outline-offset-2",
        reveal !== undefined
          ? "min-h-0 w-full overflow-y-auto overscroll-contain select-text [&>:first-child]:shrink-0 [&>:last-child]:min-h-0 [&>:last-child>:not([data-card-body])]:shrink-0"
          : wide
            ? "w-full max-w-160"
            : details?.kind === "approval"
              ? "w-full max-w-140"
              : "w-fit max-w-[min(100%,--spacing(140))]",
      )}
    >
      {content}
    </NeedsYouCard>
  );
}
