import { methods, type SessionPullLink, type SessionLinks } from "@whaleshark/protocol";
import {
  CircleCheck,
  CircleDot,
  Ellipsis,
  ExternalLink,
  Eye,
  EyeOff,
  GitPullRequest,
  RefreshCw,
  Unlink,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { githubAddress } from "../git/publish";
import { repositoryKey } from "../forge/navigation";
import { showView } from "../history/history";
import { useSource } from "../sessions/data";
import type { Session } from "../sessions/model";
import { pullRequestIcons } from "../sessions/PullRequestChip";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { linkColors } from "../ui/github";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { Menu, MenuItem } from "../ui/Menu";
import { Revealed } from "../ui/Revealed";
import type { LinksState } from "./use-links";
import {
  attentionColor,
  linkInput,
  linkKey,
  pullFacts,
  repositoryName,
  sameRepository,
  type Fact,
  type LinkItem,
} from "./words";

/** How long Undo stays after a link is removed. */
export const undoTime = 8000;

type Issue = SessionLinks["issues"][number];
type Kind = "pullRequest" | "issue";
interface Removed {
  kind: Kind;
  item: LinkItem;
  watched: boolean;
}

const tones: Record<Fact["tone"], string> = {
  failed: linkColors.closed,
  attention: attentionColor,
  running: "text-working",
  passed: linkColors.open,
  quiet: "text-muted",
};

type Home = { forge: string; owner: string; name: string } | null;
const inForge = (item: LinkItem, home: Home) => !home || sameRepository(item.repository, home);

const isWatched = ({ watch }: SessionPullLink) =>
  watch?.state === "on" || watch?.state === "paused";

function openInForge(session: Session, kind: Kind, item: LinkItem) {
  showView({
    kind: "forge",
    machine: session.machine,
    project: session.project,
    tab: kind === "issue" ? "issues" : "pullRequests",
    item: String(item.number),
    repository: repositoryKey(item.repository),
  });
}

function openAddress(item: LinkItem) {
  const url = githubAddress(item.url);
  if (url) window.open(url, "_blank", "noopener,noreferrer");
}

function rowName(item: LinkItem, words: string[]) {
  return [`#${item.number} ${item.title}`, ...words].join(", ");
}

function Row({
  item,
  icon,
  name,
  itemKey,
  repository,
  facts,
  problem,
  children,
  onOpen,
}: {
  item: LinkItem;
  icon: ReactNode;
  name: string;
  itemKey: string;
  repository: boolean;
  facts?: Fact[];
  problem?: string;
  children: ReactNode;
  onOpen: () => void;
}) {
  return (
    <div className="flex items-start gap-1 rounded-md px-1 hover:bg-hover">
      <button
        type="button"
        data-link={itemKey}
        aria-label={name}
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-start gap-2 rounded-md px-1 py-1.5 text-left"
      >
        <span className="mt-0.5 shrink-0 [&_svg]:size-4">{icon}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 gap-1.5">
            <span className="min-w-0 truncate font-medium">
              <Revealed controls text={item.title} />
            </span>
            <span className="shrink-0 text-muted">#{item.number}</span>
          </span>
          {repository && (
            <span className="truncate text-small text-muted">
              {repositoryName(item.repository)}
            </span>
          )}
          {!!facts?.length && (
            <span className="flex flex-wrap gap-x-2.5 text-small">
              {facts.map(({ text, tone }) => (
                <span key={text} className={tones[tone]}>
                  {text}
                </span>
              ))}
            </span>
          )}
          {problem && (
            <span className="text-small text-error">
              Could not refresh: <Revealed controls text={problem} />
            </span>
          )}
        </span>
      </button>
      <span className="flex shrink-0 items-center py-0.5">{children}</span>
    </div>
  );
}

function RowMenu({
  session,
  kind,
  item,
  home,
  disabled,
  onUnlink,
}: {
  session: Session;
  kind: Kind;
  item: LinkItem;
  home: Home;
  disabled: boolean;
  onUnlink: () => void;
}) {
  return (
    <Menu
      align="end"
      trigger={<IconButton label={`Actions for #${item.number}`} icon={<Ellipsis />} />}
    >
      {inForge(item, home) && (
        <MenuItem icon={<GitPullRequest />} onClick={() => openInForge(session, kind, item)}>
          Open in Forge
        </MenuItem>
      )}
      {githubAddress(item.url) && (
        <MenuItem icon={<ExternalLink />} onClick={() => openAddress(item)}>
          Open on GitHub
        </MenuItem>
      )}
      <MenuItem icon={<Unlink />} disabled={disabled} onClick={onUnlink}>
        Unlink
      </MenuItem>
    </Menu>
  );
}

function LinkForm({ state }: { state: LinksState }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ text: string; failed: boolean }>();
  const hint = useId();
  const field = useRef<HTMLInputElement>(null);
  async function link() {
    const input = linkInput(text);
    if (busy) return;
    if (!input) {
      setAnswer({ text: "Write a number or an address.", failed: true });
      return;
    }
    setBusy(true);
    setAnswer(undefined);
    const outcome = await state.add(input);
    setBusy(false);
    if (outcome.ok) {
      setText("");
      setAnswer({ text: `Linked #${outcome.value.added.number}.`, failed: false });
    } else setAnswer({ text: outcome.failure.message, failed: true });
    field.current?.focus();
  }
  return (
    <form
      aria-label="Link a pull request or issue"
      className="flex flex-col gap-1 px-2"
      onSubmit={(event) => {
        event.preventDefault();
        void link();
      }}
    >
      <div className="flex gap-1.5">
        <Input
          ref={field}
          aria-label="Number or address"
          aria-describedby={hint}
          placeholder="Number or address"
          value={text}
          maxLength={2000}
          onValueChange={setText}
        />
        <Button
          type="submit"
          className="shrink-0"
          disabled={!state.connected || busy}
          focusableWhenDisabled
        >
          Link
        </Button>
      </div>
      <p id={hint} aria-live="polite" className={cx("text-small", answer?.failed && "text-error")}>
        {answer && <Revealed controls text={answer.text} />}
      </p>
    </form>
  );
}

function groupsOf(pulls: readonly SessionPullLink[]) {
  const groups: { stack: string | null; pulls: SessionPullLink[] }[] = [];
  for (const pull of pulls) {
    const stack = pull.stack?.id ?? null;
    const previous = groups.at(-1);
    if (stack !== null && previous?.stack === stack) previous.pulls.push(pull);
    else groups.push({ stack, pulls: [pull] });
  }
  return groups;
}

export function LinksList({
  session,
  state,
  home,
  focused,
  onOpen,
  onUnlink,
}: {
  session: Session;
  state: LinksState;
  /** The project's repository, or null while it is not known. */
  home: Home;
  /** The key of the row that takes the focus when the list appears. */
  focused?: string;
  onOpen: (key: string) => void;
  /** Called before the unlink is sent, as the session can change before its reply. */
  onUnlink: () => void;
}) {
  const source = useSource();
  const { links, problems, failure, connected, refreshing } = state;
  const [removed, setRemoved] = useState<Removed>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLElement>(null);
  const hasLinks = links !== null;
  const wanted = useRef(focused);
  useLayoutEffect(() => {
    if (wanted.current === undefined || !hasLinks) return;
    const row = list.current?.querySelector<HTMLElement>(
      `[data-link=${CSS.escape(wanted.current)}]`,
    );
    wanted.current = undefined;
    (row ?? heading.current)?.focus();
  }, [hasLinks]);
  useEffect(() => {
    if (!removed) return;
    const timer = setTimeout(() => setRemoved(undefined), undoTime);
    return () => clearTimeout(timer);
  }, [removed]);

  async function watch(pull: SessionPullLink, on: boolean) {
    const params = methods["pullRequests.watch"].params.safeParse({
      session: session.id,
      repository: pull.repository,
      number: pull.number,
      on,
    });
    if (!params.success) return "This pull request cannot be watched.";
    const outcome = await source.watch({ ...params.data, session: session.id });
    await state.reload();
    return outcome.ok ? undefined : outcome.failure.message;
  }
  async function act(key: string, run: () => Promise<string | undefined>) {
    if (busy !== undefined) return;
    setBusy(key);
    setError(undefined);
    const message = await run();
    setBusy(undefined);
    setError(message);
  }
  const unlink = (kind: Kind, item: LinkItem) =>
    act(linkKey(kind, item), async () => {
      const { repository, number } = item;
      onUnlink();
      const outcome = await state.remove({ kind, repository, number });
      if (!outcome.ok) return outcome.failure.message;
      setRemoved({ kind, item, watched: "watch" in item && isWatched(item) });
      heading.current?.focus();
      return undefined;
    });
  const undo = ({ item, watched }: Removed) =>
    act("undo", async () => {
      setRemoved(undefined);
      heading.current?.focus();
      const { repository, number } = item;
      const outcome = await state.add({ repository, number });
      if (!outcome.ok) return outcome.failure.message;
      return watched && "watch" in item ? watch(item, true) : undefined;
    });

  const items: LinkItem[] = links ? [...links.pulls, ...links.issues] : [];
  const mixed =
    new Set(items.map((item) => repositoryName(item.repository).toLowerCase())).size > 1;
  const disabled = !connected || busy !== undefined;
  const problemOf = (kind: Kind, item: LinkItem) =>
    problems.find((problem) => linkKey(problem.kind, problem) === linkKey(kind, item))?.message;

  const pullRow = (pull: SessionPullLink) => {
    const Icon = pullRequestIcons[pull.state];
    const facts = pullFacts(pull);
    const { stack } = pull;
    const on = isWatched(pull);
    const open = pull.state === "open" || pull.state === "draft";
    const key = linkKey("pullRequest", pull);
    return (
      <Row
        item={pull}
        itemKey={key}
        icon={<Icon aria-hidden data-icon={pull.state} className={linkColors[pull.state]} />}
        name={rowName(pull, [
          pull.state,
          ...facts.map(({ text }) => text.toLowerCase()).filter((text) => text !== pull.state),
          ...(stack ? [`layer ${stack.position} of ${stack.size}`] : []),
        ])}
        repository={mixed}
        facts={facts}
        problem={problemOf("pullRequest", pull)}
        onOpen={() => onOpen(key)}
      >
        {open && session.archivedAt === null && (
          <IconButton
            label={`Watch pull request #${pull.number}`}
            tooltip={on ? "Stop watching" : "Watch: wake the agent when something needs it"}
            icon={on ? <Eye /> : <EyeOff />}
            pressed={on}
            disabled={disabled}
            focusableWhenDisabled
            onPressedChange={(next) => void act(key, () => watch(pull, next))}
          />
        )}
        <RowMenu
          session={session}
          kind="pullRequest"
          item={pull}
          home={home}
          disabled={disabled}
          onUnlink={() => void unlink("pullRequest", pull)}
        />
      </Row>
    );
  };
  const issueRow = (issue: Issue) => {
    const open = issue.state === "open";
    const Icon = open ? CircleDot : CircleCheck;
    return (
      <Row
        item={issue}
        itemKey={linkKey("issue", issue)}
        icon={<Icon aria-hidden className={open ? linkColors.open : linkColors.merged} />}
        name={rowName(issue, ["issue", issue.state])}
        repository={mixed}
        problem={problemOf("issue", issue)}
        onOpen={() =>
          inForge(issue, home) ? openInForge(session, "issue", issue) : openAddress(issue)
        }
      >
        <RowMenu
          session={session}
          kind="issue"
          item={issue}
          home={home}
          disabled={disabled}
          onUnlink={() => void unlink("issue", issue)}
        />
      </Row>
    );
  };

  return (
    <section ref={list} aria-labelledby="linked-items" className="flex flex-col gap-1 px-1 py-2">
      <header className="flex items-center justify-between pl-2">
        <h2
          id="linked-items"
          ref={heading}
          tabIndex={-1}
          className="text-small font-medium text-muted outline-none"
        >
          Pull requests and issues
        </h2>
        <IconButton
          label="Refresh all"
          icon={<RefreshCw className={refreshing ? "animate-spin" : undefined} />}
          disabled={!connected || refreshing}
          focusableWhenDisabled
          onClick={() => void state.refresh(true)}
        />
      </header>
      {!links && !failure && (
        <p role="status" className="px-2 text-muted">
          {connected ? "Reading the links…" : "Not connected."}
        </p>
      )}
      {failure && (
        <div className="flex flex-col items-start gap-1.5 px-2 pb-1">
          <p role="alert" className="text-small text-error">
            <Revealed controls text={failure} />
          </p>
          <Button disabled={!connected || refreshing} onClick={() => void state.refresh()}>
            Try again
          </Button>
        </div>
      )}
      {links && links.pulls.length > 0 && (
        <ul aria-label={`Pull requests, ${links.pulls.length}`} className="flex flex-col gap-1">
          {groupsOf(links.pulls).map(({ stack, pulls }) => {
            const whole = links.stacks.find(({ id }) => id === stack);
            if (!whole)
              return pulls.map((pull) => (
                <li key={linkKey("pullRequest", pull)}>{pullRow(pull)}</li>
              ));
            const missing = whole.size - pulls.length;
            return (
              <li key={stack} className="rounded-lg border border-line bg-surface py-1">
                <p className="px-2 pb-0.5 text-meta text-muted">
                  Stack of {whole.size}
                  {missing > 0 && `, ${missing} not linked`}
                </p>
                <ul aria-label={`Stack on ${whole.base}, top first`}>
                  {pulls.toReversed().map((pull) => (
                    <li
                      key={linkKey("pullRequest", pull)}
                      className="relative before:absolute before:top-7 before:-bottom-1.5 before:left-[0.9375rem] before:w-px before:bg-line-strong"
                    >
                      {pullRow(pull)}
                    </li>
                  ))}
                </ul>
                <p className="flex items-center gap-2 px-2 pt-0.5 text-meta text-muted">
                  <span
                    aria-hidden
                    className="ml-1 size-2 rounded-full border border-line-strong"
                  />
                  <Revealed controls text={whole.base} />
                </p>
              </li>
            );
          })}
        </ul>
      )}
      {links && links.issues.length > 0 && (
        <>
          <h3 className="mt-2 px-2 text-small font-medium text-muted">Issues</h3>
          <ul aria-label={`Issues, ${links.issues.length}`} className="flex flex-col gap-1">
            {links.issues.map((issue) => (
              <li key={linkKey("issue", issue)}>{issueRow(issue)}</li>
            ))}
          </ul>
        </>
      )}
      {links && !items.length && <p className="px-2 text-muted">Nothing is linked yet.</p>}
      <div role="alert" className="px-2 text-small text-error empty:hidden">
        {error && <Revealed controls text={error} />}
      </div>
      {removed && (
        <div
          role="status"
          className="mx-2 flex items-center justify-between rounded-md bg-elevated px-2 py-1 text-small"
        >
          <span>Unlinked #{removed.item.number}.</span>
          <Button disabled={disabled} onClick={() => void undo(removed)}>
            Undo
          </Button>
        </div>
      )}
      <div className="mt-2">
        <LinkForm state={state} />
      </div>
    </section>
  );
}
