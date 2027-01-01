import {
  canHaveSideChat,
  chatState,
  listTab,
  openSideChat,
  showChatTab,
  tabForChat,
  useChatList,
} from "../side-chat";
import { chooseDesktopHere, useSessionDesktop } from "../devices";
import { useSavedSetting } from "../saved-settings";
import { PathText, plainText, useSessionFolderStatus } from "../git";
import { goneWorktree } from "../worktrees";
import { Arrange } from "./Arrange";
import { knownLayout, useSummaryMenu } from "./Choices";
import { useServices } from "./Services";
import { goOnFeature, type SummaryLayout, type SummaryRow } from "@whaleshark/protocol";
import { SelectionArea } from "../composer";
import {
  Files,
  FolderGit2,
  GitFork,
  MessagesSquare,
  Webhook,
  CalendarClock,
  Check,
  CircleAlert,
  Ellipsis,
  FileDiff,
  ListTree,
  MessageSquare,
  Monitor,
  Square,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { contextLevel, contextPercent, ContextMeter } from "../agent-line";
import { useEditTotals } from "../changes";
import { ConnectionIcon, useMachineName, useComputerReading } from "../machines";
import { useCapabilities } from "../new-session";
import { useScheduleLabel } from "../schedules";
import {
  Dot,
  hasFeature,
  useConnection,
  useMinuteClock,
  type LinkedItem,
  linkedItemIcons,
  type Session,
  showDetails,
  useAskedDetails,
  useLinkedItems,
  useOrigin,
  useShowBeside,
  useSource,
  useFromSource,
} from "../sessions";
import { PageHeader, showToolsTab, type ToolTab, useShortHeader } from "../shell";
import {
  subagentEntries,
  type SubagentEntry,
  showSubagents,
  showTask,
  type SubagentState,
  useSubagents,
} from "../subagents";
import { messageTime } from "../timeline";
import { Button } from "../ui/Button";
import { count } from "../ui/count";
import { IconButton } from "../ui/IconButton";
import { AnchoredPopover, Popover } from "../ui/Popover";
import { Revealed } from "../ui/Revealed";
import { SectionHeading } from "../ui/SectionHeading";
import { ChooseLimits, isLow, LimitMeter, usable, useSessionLimits } from "../usage";
import { Branch } from "./Branch";
import { Line, LineButton } from "./Line";
import { latestPlan, type Plan } from "./plan";
import { ToDo } from "./ToDo";

const name = "Session summary";
/** How many rows a list on the card shows before it says how many more there are. */
const rowsShown = 3;

function Computer({ session }: { session: Session }) {
  const machine = useMachineName(session.machine);
  return (
    <Line icon={<ConnectionIcon machine={session.machine} />}>
      <span
        data-summary-copy={machine}
        data-copy-label="Copy computer name"
        title={machine}
        className="select-text"
      >
        <Revealed text={machine} />
      </span>
    </Line>
  );
}

function StartedByAutomation({ id }: { id: string }) {
  const { label, open } = useScheduleLabel(id, "Started");
  const line = { icon: <CalendarClock />, children: <Revealed text={label} controls /> };
  return open ? <LineButton {...line} title={label} onClick={open} /> : <Line {...line} />;
}

function StartedBySession({ session }: { session: Session }) {
  const origin = useOrigin(session.parent ?? session.startedBy);
  if (!origin) return null;
  const line = {
    icon: <MessageSquare />,
    children: (
      <>
        <span className="text-muted">{session.parent ? "Subagent of" : "Started by"}</span>{" "}
        <bdi>{origin.name}</bdi>
      </>
    ),
  };
  return origin.open ? (
    <LineButton
      {...line}
      aria-label={`Open session ${origin.name}`}
      title={origin.name}
      onClick={origin.open}
    />
  ) : (
    <Line {...line} />
  );
}

function Changes({
  totals,
  onClick,
}: {
  totals: { added: number; removed: number } | null;
  onClick: () => void;
}) {
  return (
    <LineButton
      icon={<FileDiff />}
      onClick={onClick}
      end={
        totals && (
          <span className="flex gap-1.5">
            <span className="text-diff-add-fg">+{count(totals.added)}</span>
            <span className="text-diff-del-fg">−{count(totals.removed)}</span>
          </span>
        )
      }
    >
      Changes
    </LineButton>
  );
}

function More({
  all,
  counted = true,
  onClick,
}: {
  all: number;
  /** Whether `all` is every one there is, and not only those found so far. */
  counted?: boolean;
  onClick: () => void;
}) {
  if (all <= rowsShown) return null;
  return (
    <LineButton icon={<Ellipsis />} onClick={onClick}>
      <span className="text-muted">{counted ? `${count(all - rowsShown)} more` : "More"}</span>
    </LineButton>
  );
}

const subagentIcons: Record<SubagentState, (says: string) => ReactNode> = {
  asks: (says) => <Dot look="asks" title={says} />,
  running: (says) => <Dot look="working" title={says} />,
  done: () => <Check aria-hidden data-state="done" />,
  failed: () => <CircleAlert aria-hidden data-state="failed" className="text-error" />,
  stopped: () => <Square aria-hidden data-state="stopped" className="size-3!" />,
};

function Subagents({
  entries,
  counted,
  showAll,
}: {
  entries: readonly SubagentEntry[];
  counted: boolean;
  showAll: () => void;
}) {
  return (
    <div>
      <SectionHeading
        level={3}
        className="px-2"
        end={
          <Button
            variant="quiet"
            size="small"
            onClick={showAll}
            aria-label={`Show ${entries.length} ${entries.length === 1 ? "subagent" : "subagents"}`}
          >
            {entries.length}
            {!counted && "+"}
          </Button>
        }
      >
        Subagents
      </SectionHeading>
      {entries.slice(0, rowsShown).map(({ key, name, state, says, open }) => (
        <LineButton
          key={key}
          icon={subagentIcons[state](says)}
          title={`${name}: ${says}`}
          aria-label={`${name}, ${says}`}
          onClick={open}
        >
          <bdi>{name}</bdi>
        </LineButton>
      ))}
      <More all={entries.length} counted={counted} onClick={showAll} />
    </div>
  );
}

function Links({ items, show }: { items: readonly LinkedItem[]; show: () => void }) {
  return (
    <>
      <SectionHeading level={3} className="px-2">
        PRs and issues
      </SectionHeading>
      {items.slice(0, rowsShown).map((item) => {
        const Icon = linkedItemIcons[item.kind];
        const kind = item.kind === "issue" ? "Issue" : "Pull request";
        return (
          <LineButton
            key={`${kind}:${item.number}:${item.title}`}
            icon={<Icon aria-hidden data-icon={item.state} className={item.color} />}
            end={`#${item.number}`}
            title={item.title}
            aria-label={`${kind} #${item.number}, ${item.state}${item.title && ", " + item.title}`}
            onClick={show}
          >
            <Revealed text={item.title || kind} />
          </LineButton>
        );
      })}
      <More all={items.length} onClick={show} />
    </>
  );
}

function Continuation({ session }: { session: Session }) {
  const source = useSource();
  const supported = hasFeature(useConnection(), goOnFeature);
  const now = useMinuteClock();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const time = session.limitWait?.resetsAt ?? null;

  async function undo() {
    setBusy(true);
    const result = await source.goOn(session.id, false);
    setFailure(result.ok ? null : result.failure.message);
    setBusy(false);
  }

  return (
    <div className="px-2 py-1 text-small">
      <div className="flex items-center gap-2">
        <p className="flex-1">
          This session goes on by itself after the reset
          {usable(time) && time > now ? ` at ${messageTime(time, now)}` : ""}.
        </p>
        {supported && session.parent == null && (
          <Button variant="quiet" size="small" disabled={busy} onClick={() => void undo()}>
            Undo
          </Button>
        )}
      </div>
      {failure && (
        <p role="alert" className="text-error wrap-anywhere">
          {failure}
        </p>
      )}
    </div>
  );
}

function useFacts(session: Session) {
  const source = useSource();
  const subagents = useSubagents(session);
  const showBeside = useShowBeside(session);
  const capabilities = useCapabilities(source, session.agent);
  const plan: Plan | null = session.plan
    ? { kind: "steps", steps: session.plan }
    : latestPlan(subagents.items);
  return {
    plan: plan?.kind === "steps" && plan.steps.length === 0 ? null : plan,
    totals: useEditTotals(subagents.items),
    whole: !subagents.hasOlder,
    subagents: subagentEntries(subagents, source, (id) => showBeside(() => showTask(id))),
    sideChat: canHaveSideChat(session, capabilities),
    hasContext:
      capabilities.contextUsage && !!session.context && contextPercent(session.context) !== null,
    ...useSessionLimits(session),
    contextLow:
      capabilities.contextUsage &&
      !!session.context &&
      contextPercent(session.context) !== null &&
      contextLevel(session.context) !== "normal",
  };
}

function Content({
  session,
  facts,
  close,
  layout,
  shown,
}: {
  session: Session;
  facts: ReturnType<typeof useFacts>;
  close: () => void;
  layout: SummaryLayout;
  shown: Set<SummaryRow>;
}) {
  const { plan, totals, whole, subagents, limit, isUnanswered } = facts;
  const project = useFromSource((state) =>
    state?.projects.find((item) => item.id === session.project),
  );
  const withoutFolder = project?.withoutFolder;
  const gone = useFromSource((state) => goneWorktree(session, state?.sessions));
  const desktop = useSessionDesktop(shown.has("computer") ? session : null);
  const reading = useComputerReading(shown.has("resources"));
  const services = useServices(session, shown.has("servers"), close);
  const links = useLinkedItems(session);
  const { chats } = useChatList(facts.sideChat && shown.has("sideChat") ? session.id : undefined);
  const {
    folder: path,
    root,
    branch,
    worktree,
  } = useSessionFolderStatus(
    session,
    !withoutFolder &&
      (shown.has("branch") || shown.has("folder") || shown.has("repository") || shown.has("git")),
  );
  const folder = path ?? (worktree ? null : (project?.path ?? null));
  const showBeside = useShowBeside(session);
  const showTab = (tab: ToolTab) => {
    close();
    showBeside(() => showToolsTab(tab));
  };
  const content: Record<SummaryRow, ReactNode> = {
    computer: (
      <>
        <Computer session={session} />
        {desktop && (
          <LineButton
            icon={<Monitor />}
            onClick={() => {
              chooseDesktopHere(session);
              showTab("device");
            }}
            end={desktop.use?.person ? "In use" : "Watch"}
          >
            Linux desktop
          </LineButton>
        )}
      </>
    ),
    folder: !withoutFolder && (folder || (worktree && project)) && (
      <Branch session={session} folder={folder} worktree={worktree} project={project?.name} />
    ),
    files: !withoutFolder && !gone && (
      <LineButton icon={<Files />} onClick={() => showTab("files")}>
        Open in Files
      </LineButton>
    ),
    commands: !withoutFolder && services.commands,
    branch: !withoutFolder && (branch || links.length > 0) && (
      <>
        {branch && <Branch session={session} folder={folder} branch={branch} worktree={worktree} />}
        {links.length > 0 && <Links items={links} show={() => showTab("pull-request")} />}
      </>
    ),
    git: !withoutFolder && !gone && root && (
      <LineButton icon={<GitFork />} onClick={() => showTab("git")}>
        Git actions
      </LineButton>
    ),
    repository: !withoutFolder && root && (
      <Line icon={<FolderGit2 />}>
        <span title={plainText(root)} className="select-text">
          <PathText text={root} />
        </span>
      </Line>
    ),
    changes: !withoutFolder && totals && (
      <Changes totals={whole ? totals : null} onClick={() => showTab("changes")} />
    ),
    servers: services.servers,
    automations: (session.schedule || session.webhook) && (
      <>
        {session.webhook && <Line icon={<Webhook />}>Started by a webhook</Line>}
        {session.schedule && <StartedByAutomation id={session.schedule} />}
      </>
    ),
    origin: (session.parent || session.startedBy || subagents.length > 0) && (
      <>
        <StartedBySession session={session} />
        {subagents.length > 0 && (
          <Subagents
            entries={subagents}
            counted={whole}
            showAll={() => {
              close();
              showBeside(showSubagents);
            }}
          />
        )}
      </>
    ),
    sideChat: facts.sideChat && (
      <>
        <LineButton
          aria-label="Open side chat"
          icon={<MessagesSquare />}
          onClick={() => {
            close();
            showBeside(openSideChat);
          }}
        >
          Side chat
        </LineButton>
        {!!chats?.length && (
          <>
            <SectionHeading level={3} className="px-2">
              Side chats
            </SectionHeading>
            {chats.slice(0, rowsShown).map(({ id, title, state }) => (
              <LineButton
                key={id}
                icon={<MessageSquare />}
                title={title}
                end={chatState[state]}
                onClick={() => {
                  close();
                  showBeside(() => showChatTab(tabForChat(session, id)));
                }}
              >
                <bdi>{title}</bdi>
              </LineButton>
            ))}
            <More
              all={chats.length}
              onClick={() => {
                close();
                showBeside(() => showChatTab(listTab));
              }}
            />
          </>
        )}
      </>
    ),
    plan: plan && <ToDo plan={plan} />,
    limits: limit ? (
      <LimitMeter key={session.id} limit={limit} />
    ) : (
      isUnanswered && <ChooseLimits />
    ),
    context: facts.hasContext && <ContextMeter key={session.agent} session={session} />,
    resources: reading &&
      (reading.processor !== undefined ||
        reading.memory !== undefined ||
        reading.disk !== undefined) && (
        <div className="flex justify-between gap-1 px-2 py-1 text-meta text-muted tabular-nums">
          {(["processor", "memory", "disk"] as const).map((key) => (
            <div key={key} className="flex flex-col capitalize">
              {key}
              <span className="text-small text-primary">
                {reading[key] === undefined ? "—" : reading[key] + "%"}
              </span>
            </div>
          ))}
        </div>
      ),
  };
  return (
    <>
      {session.limitWait?.action === "continue" && (
        <Continuation key={session.id} session={session} />
      )}
      <Arrange layout={layout} content={content} />
    </>
  );
}

/**
  What a session is about, at a glance: the card beside its conversation, or, where there is no room
  for one, the same behind the button in the header.
*/
export function SessionSummary({
  session,
  beside,
  wanted,
  setWanted,
}: {
  session: Session;
  beside: boolean;
  wanted: boolean;
  setWanted: (wanted: boolean) => void;
}) {
  const [over, setOver] = useState(false);
  const card = useRef<HTMLElement>(null);
  const asked = useAskedDetails() === session.id;
  useEffect(() => {
    if (!asked) return;
    showDetails(null);
    if (!beside) setOver(true);
    else if (wanted)
      card.current?.animate?.(
        [{ outline: "2px solid var(--accent)" }, { outline: "2px solid transparent" }],
        900,
      );
    else setWanted(true);
  }, [asked, beside, wanted, setWanted]);
  const facts = useFacts(session);
  const shown = beside && wanted;
  const [layout] = useSavedSetting("session.summaryLayout");
  const visible = new Set(
    knownLayout(layout).flatMap((section) =>
      section.rows.filter((row) => row.shown).map((row) => row.id),
    ),
  );
  const choices = useSummaryMenu();
  const low = [
    (!shown || !visible.has("context")) && facts.contextLow && "the context is nearly full",
    (!shown || !visible.has("limits")) &&
      facts.limit?.tightest &&
      isLow(facts.limit.tightest.left) &&
      "a limit is nearly used up",
  ].filter(Boolean);
  const warns = low.length > 0;
  const menuButton = useShortHeader();
  const button = {
    label: name,
    icon: (
      <>
        <ListTree />
        {warns && (
          <span
            aria-hidden
            data-warns
            className="absolute top-1 right-1 size-1.5 rounded-full bg-appr-badge-fg"
          />
        )}
      </>
    ),
    className: "relative order-2",
    "aria-description": warns ? low.join(", ") : undefined,
  };
  const content = (
    <SelectionArea session={session} close={beside ? undefined : () => setOver(false)}>
      <Content
        layout={layout}
        shown={visible}
        session={session}
        facts={facts}
        close={() => setOver(false)}
      />
      {choices.menu}
    </SelectionArea>
  );
  const layer = (
    <div onContextMenu={choices.open} className="-m-2 max-h-[70dvh] overflow-y-auto">
      {content}
    </div>
  );
  return (
    <>
      <PageHeader>
        {beside ? (
          <IconButton {...button} pressed={wanted} onPressedChange={setWanted} />
        ) : menuButton && !warns ? (
          over && (
            <AnchoredPopover
              label={name}
              anchor={menuButton}
              align="end"
              finalFocus={() => menuButton() ?? true}
              onClose={() => setOver(false)}
            >
              {layer}
            </AnchoredPopover>
          )
        ) : (
          <Popover
            label={name}
            side="bottom"
            open={over}
            onOpenChange={setOver}
            trigger={<IconButton {...button} />}
          >
            {layer}
          </Popover>
        )}
      </PageHeader>
      {shown && (
        <aside
          onContextMenu={choices.open}
          ref={card}
          aria-label={name}
          className="absolute top-2 right-4 min-[1920px]:right-[max(4*var(--spacing),50%-500px-70*var(--spacing))] z-10 max-h-[calc(100%-1.5rem)] w-66 overflow-y-auto rounded-card bg-fill p-1.5"
        >
          {content}
        </aside>
      )}
    </>
  );
}
