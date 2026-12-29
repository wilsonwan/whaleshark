import { X } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { useMachineName } from "../machines";
import { useSource } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { Tooltip } from "../ui/Tooltip";
import { loginOn } from "./all-reads";
import {
  dismissClosing,
  mostAtOnce,
  startClosing,
  stopClosing,
  useClosing,
  type Closing,
  type Ended,
  type NotClosed,
  type PullToClose,
} from "./closing";
import { repositoryKey } from "./navigation";
import type { Picks } from "./picks";

/** How long it says that all of them were closed, in milliseconds. */
export const closedNoticeMs = 15_000;

const pulls = (count: number) => (count === 1 ? "1 pull request" : `${count} pull requests`);
const fullName = ({ repository }: PullToClose) => repository.owner + "/" + repository.name;

function endedText({ closed, left }: Ended) {
  const count = (how: NotClosed["how"]) => left.filter((each) => each.how === how).length;
  const some = (number: number, words: string) => number > 0 && `${number} ${words}`;
  return [
    closed ? pulls(closed) + " closed" : "No pull request closed",
    some(count("refused"), "not closed"),
    some(count("unknown"), "may be closed"),
    some(count("untried"), "not tried"),
  ]
    .filter(Boolean)
    .join(", ");
}

const reasonText = ({ how, reason }: NotClosed) =>
  how === "unknown"
    ? "May be closed. " + reason
    : how === "untried"
      ? "Not tried. " + reason
      : reason;

const runningText = ({ at, total, stopping }: NonNullable<Closing["running"]>) =>
  stopping ? "Stopping…" : `Closing ${at} of ${total}…`;

function PullTitle({ pull }: { pull: PullToClose }) {
  return (
    <span className="wrap-anywhere">
      #{pull.number} <Revealed controls text={pull.title} />
    </span>
  );
}

function EndedNotice({
  run,
  busy,
  retry,
}: {
  run: Ended;
  busy: boolean;
  retry: (pulls: PullToClose[]) => void;
}) {
  const { id, left } = run;
  const passes = !left.length;
  useEffect(() => {
    if (!passes) return;
    const timer = setTimeout(() => dismissClosing(id), closedNoticeMs);
    return () => clearTimeout(timer);
  }, [id, passes]);
  const again = left.flatMap((each) => (each.again ? each.pull : []));
  return (
    <section
      aria-label="Closed pull requests"
      className="flex shrink-0 flex-col rounded-card bg-fill py-0.5 pr-0.5 pl-2.5 text-small"
    >
      <div className="flex min-h-7 items-center gap-1">
        <span className="min-w-0 flex-1 text-pretty">{endedText(run)}</span>
        <IconButton label="Dismiss" icon={<X />} onClick={() => dismissClosing(id)} />
      </div>
      {left.length > 0 && (
        <ul className="flex max-h-32 flex-col gap-1.5 overflow-y-auto pr-2 pb-1.5">
          {left.map((each) => (
            <li key={each.pull.key} className="flex flex-col">
              <PullTitle pull={each.pull} />
              <span className="line-clamp-3 text-muted wrap-anywhere" title={each.reason}>
                <Revealed controls text={fullName(each.pull) + " · " + reasonText(each)} />
              </span>
            </li>
          ))}
        </ul>
      )}
      {again.length > 0 && (
        <Button
          size="small"
          className="mb-1.5 self-start"
          disabled={busy}
          onClick={() => retry(again)}
        >
          Try again
        </Button>
      )}
    </section>
  );
}

function AskedPull({
  pull,
  place,
  login,
}: {
  pull: PullToClose;
  place: boolean;
  /** Undefined while it is being read, null when there is none. */
  login: string | null | undefined;
}) {
  const machine = useMachineName(pull.project.machine);
  const facts = [place && fullName(pull), place && login && "@" + login]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="flex flex-col">
      <PullTitle pull={pull} />
      {(facts || login === null) && (
        <span className="text-small text-muted wrap-anywhere">
          <Revealed controls text={facts} />
          {login === null && (
            <span className="text-error">
              {facts && " · "}Cannot be closed: no GitHub sign-in was found on{" "}
              <Revealed controls text={machine} />.
            </span>
          )}
        </span>
      )}
    </li>
  );
}

function ClosingQuestion({
  asked,
  waits,
  cancel,
  confirm,
}: {
  asked: readonly PullToClose[];
  /** Whether the list is still being read again. */
  waits: boolean;
  cancel: () => void;
  confirm: (pulls: PullToClose[], logins: ReadonlyMap<string, string>) => void;
}) {
  const source = useSource();
  const [read, setRead] = useState<ReadonlyMap<string, string | null>>();
  const readLogins = useEffectEvent(async (wanted: () => boolean) => {
    const folders = new Map(asked.map(({ project }) => [project.machine, project]));
    const logins = await Promise.all(
      [...folders].map(
        async ([machine, project]) => [machine, await loginOn(source, project, true)] as const,
      ),
    );
    if (wanted()) setRead(new Map(logins));
  });
  useEffect(() => {
    let open = true;
    void readLogins(() => open);
    return () => {
      open = false;
    };
  }, []);
  const loginFor = ({ project }: PullToClose) => read?.get(project.machine);
  const able = asked.filter((pull) => loginFor(pull) !== null);
  const names = new Set(able.flatMap((pull) => loginFor(pull) ?? []));
  const place = names.size > 1 || new Set(asked.map((p) => repositoryKey(p.repository))).size > 1;
  const one = able.length === 1;
  const who = names.size > 1 ? "under the sign-in shown for each" : `as @${[...names][0]}`;
  return (
    <Dialog
      open
      showClose={false}
      title={`Close ${pulls(able.length || asked.length)}?`}
      finalFocus={false}
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
      footer={
        <>
          <Button onClick={cancel}>Cancel</Button>
          <Button
            variant="danger"
            disabled={!read || !able.length || waits}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.repeat || event.nativeEvent.isComposing))
                event.preventDefault();
            }}
            onClick={() =>
              confirm(
                able,
                new Map(
                  [...read!].flatMap(([machine, login]) => (login ? [[machine, login]] : [])),
                ),
              )
            }
          >
            {`Close ${pulls(able.length || asked.length)}`}
          </Button>
        </>
      }
    >
      <p role="status" className="text-pretty">
        {!read
          ? "Reading the GitHub sign-in…"
          : !able.length
            ? "Sign in to GitHub first."
            : `${one ? "It is" : "They are"} closed without merging, ${who}. You can open ${
                one ? "it" : "each one"
              } again on its own page.`}
      </p>
      <ul aria-label="Pull requests to close" className="flex flex-col gap-2">
        {asked.map((pull) => (
          <AskedPull key={pull.key} pull={pull} place={place} login={loginFor(pull)} />
        ))}
      </ul>
    </Dialog>
  );
}

function PicksBar({
  picks,
  busy,
  ask,
  clear,
}: {
  picks: Picks;
  busy: boolean;
  ask: () => void;
  clear: () => void;
}) {
  const close = (
    <Button
      size="small"
      variant="quiet"
      data-close-picked=""
      disabled={busy || !picks.shown}
      focusableWhenDisabled
      aria-description={busy ? "Wait until the others are closed" : undefined}
      onClick={ask}
    >
      Close
    </Button>
  );
  return (
    <div
      role="toolbar"
      aria-label="Selected pull requests"
      className="flex shrink-0 flex-wrap items-center rounded-card border border-accent-border bg-accent-soft py-0.5 pr-0.5 pl-2.5 text-small"
    >
      <span role="status" className="min-w-0 flex-1 truncate">
        {picks.pulls.length} selected
      </span>
      {busy ? <Tooltip content="Wait until the others are closed">{close}</Tooltip> : close}
      <IconButton label="Clear selection" shortcut="Esc" icon={<X />} onClick={clear} />
      {picks.full && (
        <span role="status" className="w-full pb-1">
          {mostAtOnce} is the most at once.
        </span>
      )}
    </div>
  );
}

/** Below the rows of a list of pull requests: how closing several goes and went, and what is ticked. */
export function ClosingFoot({
  picks,
  list,
}: {
  picks: Picks;
  list: RefObject<HTMLUListElement | null>;
}) {
  const source = useSource();
  const { running, ended } = useClosing();
  const foot = useRef<HTMLDivElement>(null);
  const [question, setQuestion] = useState<{
    asked: readonly PullToClose[];
    /** Those the list had when it was asked. */
    listed: ReadonlySet<string>;
  }>();
  const asked = question?.asked.filter(
    (pull) => picks.stays(pull) || (!question.listed.has(pull.key) && !picks.listed(pull.key)),
  );
  if (question && asked!.length < question.asked.length)
    setQuestion(asked!.length ? { ...question, asked: asked! } : undefined);
  const ask = (wanted: readonly PullToClose[]) =>
    setQuestion({
      asked: wanted,
      listed: new Set(wanted.flatMap(({ key }) => (picks.listed(key) ? key : []))),
    });
  const row = () =>
    list.current?.querySelector<HTMLElement>('[data-row][tabindex="0"]') ?? list.current;
  function clear() {
    picks.clear();
    row()?.focus();
  }
  const giveFocusBack = useEffectEvent(() => {
    const again = foot.current?.querySelector<HTMLElement>("[data-close-picked]");
    (again ?? row())?.focus();
  });
  const asking = !!question;
  useEffect(() => (asking ? () => giveFocusBack() : undefined), [asking]);
  const newest = ended.at(-1);
  return (
    <>
      <p role="status" className="sr-only">
        {running ? runningText(running) : newest && endedText(newest)}
      </p>
      <div
        ref={foot}
        className="flex shrink-0 flex-col gap-1 px-2 pb-2 empty:hidden"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !picks.pulls.length || event.defaultPrevented) return;
          event.preventDefault();
          clear();
        }}
      >
        {ended.length > 0 && (
          <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
            {ended.map((run) => (
              <EndedNotice key={run.id} run={run} busy={!!running} retry={ask} />
            ))}
          </div>
        )}
        {running && (
          <div className="flex min-h-8 items-center gap-1 rounded-card bg-fill py-0.5 pr-0.5 pl-2.5 text-small">
            <span className="min-w-0 flex-1 truncate tabular-nums">{runningText(running)}</span>
            <Button size="small" variant="quiet" disabled={running.stopping} onClick={stopClosing}>
              Stop
            </Button>
          </div>
        )}
        {picks.pulls.length > 0 && (
          <PicksBar picks={picks} busy={!!running} ask={() => ask(picks.pulls)} clear={clear} />
        )}
      </div>
      {question && asked!.length > 0 && (
        <ClosingQuestion
          asked={asked!}
          waits={asked!.some(({ key }) => question.listed.has(key) && !picks.listed(key))}
          cancel={() => setQuestion(undefined)}
          confirm={(chosen, logins) => {
            setQuestion(undefined);
            picks.clear();
            void startClosing(source, chosen, logins);
          }}
        />
      )}
    </>
  );
}
