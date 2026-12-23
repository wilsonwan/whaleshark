import { Bot, CalendarClock, FileDiff, ListTree, MessageSquare } from "lucide-react";
import { useState, type ReactNode } from "react";
import { contextLevel, contextPercent, ContextMeter } from "../agent-line";
import { useEditTotals } from "../changes";
import { ConnectionIcon, useMachineName } from "../machines";
import { useCapabilities } from "../new-session";
import { useScheduleLabel } from "../schedules";
import {
  type LinkedItem,
  linkedItemIcons,
  projectName,
  type Session,
  useLinkedItems,
  useOrigin,
  useSource,
  useSourceState,
} from "../sessions";
import { PageHeader, showToolsTab } from "../shell";
import { subagentCounts, useSubagents } from "../subagents";
import { count } from "../ui/count";
import { IconButton } from "../ui/IconButton";
import { Popover } from "../ui/Popover";
import { Revealed } from "../ui/Revealed";
import { SectionHeading } from "../ui/SectionHeading";
import { isLow, LimitMeter, useTightestLimit } from "../usage";
import { Branch } from "./Branch";
import { Line, LineButton } from "./Line";
import { latestPlan, type Plan } from "./plan";
import { openSteps, ToDo } from "./ToDo";

const name = "Session summary";
const linksShown = 5;

function Where({ session }: { session: Session }) {
  const machine = useMachineName(session.machine);
  const project = projectName(useSourceState(), session.project);
  return (
    <Line
      icon={<ConnectionIcon machine={session.machine} />}
      end={
        <span title={project}>
          <Revealed text={project} />
        </span>
      }
    >
      <span title={machine}>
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

function Changes({ totals }: { totals: { added: number; removed: number } | null }) {
  return (
    <LineButton
      icon={<FileDiff />}
      onClick={() => showToolsTab("changes")}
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

function Subagents({ running, needsYou }: { running: number; needsYou: number }) {
  const states = [
    running > 0 && `${count(running)} running`,
    needsYou > 0 && `${count(needsYou)} ${needsYou === 1 ? "needs" : "need"} you`,
  ];
  return (
    <LineButton
      icon={<Bot />}
      end={states.filter(Boolean).join(", ")}
      onClick={() => showToolsTab("subagents")}
    >
      Subagents
    </LineButton>
  );
}

function Links({ items }: { items: readonly LinkedItem[] }) {
  const more = items.length - linksShown;
  return (
    <>
      <SectionHeading level={3} className="px-2">
        PRs and issues
      </SectionHeading>
      {items.slice(0, linksShown).map((item) => {
        const Icon = linkedItemIcons[item.kind];
        const kind = item.kind === "issue" ? "Issue" : "Pull request";
        return (
          <LineButton
            key={`${kind}:${item.number}:${item.title}`}
            icon={<Icon aria-hidden data-icon={item.state} className={item.color} />}
            end={`#${item.number}`}
            title={item.title}
            aria-label={`${kind} #${item.number}, ${item.state}${item.title && ", " + item.title}`}
            onClick={() => showToolsTab("pull-request")}
          >
            <Revealed text={item.title || kind} />
          </LineButton>
        );
      })}
      {more > 0 && (
        <LineButton icon={null} onClick={() => showToolsTab("pull-request")}>
          <span className="text-muted">and {count(more)} more</span>
        </LineButton>
      )}
    </>
  );
}

function Group({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col border-line py-1 not-first:border-t empty:hidden">{children}</div>
  );
}

function useFacts(session: Session) {
  const subagents = useSubagents(session);
  const capabilities = useCapabilities(useSource(), session.agent);
  const plan: Plan | null = session.plan
    ? { kind: "steps", steps: session.plan }
    : latestPlan(subagents.items);
  return {
    plan: plan?.kind === "steps" && plan.steps.length === 0 ? null : plan,
    totals: useEditTotals(subagents.items),
    whole: !subagents.hasOlder,
    subagents: subagentCounts(subagents),
    links: useLinkedItems(session),
    limit: useTightestLimit(session),
    contextLow:
      capabilities.contextUsage &&
      !!session.context &&
      contextPercent(session.context) !== null &&
      contextLevel(session.context) !== "normal",
  };
}

function Content({ session, facts }: { session: Session; facts: ReturnType<typeof useFacts> }) {
  const { plan, totals, whole, subagents, links, limit } = facts;
  const working = openSteps(plan);
  return (
    <>
      {plan && working && (
        <Group>
          <ToDo plan={plan} />
        </Group>
      )}
      <Group>
        <Where session={session} />
        <Branch session={session} />
        {totals && <Changes totals={whole ? totals : null} />}
        {session.schedule && <StartedByAutomation id={session.schedule} />}
        <StartedBySession session={session} />
        {subagents.running + subagents.needsYou > 0 && <Subagents {...subagents} />}
        {plan && !working && <ToDo plan={plan} />}
      </Group>
      {links.length > 0 && (
        <Group>
          <Links items={links} />
        </Group>
      )}
      <Group>
        <ContextMeter key={session.agent} session={session} />
        {limit && <LimitMeter limit={limit} />}
      </Group>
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
  const facts = useFacts(session);
  const shown = beside && wanted;
  const low = [
    facts.contextLow && "the context is nearly full",
    facts.limit && isLow(facts.limit.left) && "a limit is nearly used up",
  ].filter(Boolean);
  const warns = low.length > 0 && !shown;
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
  const content = <Content session={session} facts={facts} />;
  return (
    <>
      <PageHeader>
        {beside ? (
          <IconButton {...button} pressed={wanted} onPressedChange={setWanted} />
        ) : (
          <Popover
            label={name}
            side="bottom"
            open={over}
            onOpenChange={setOver}
            trigger={<IconButton {...button} />}
          >
            <div className="-m-2 max-h-[70dvh] overflow-y-auto">{content}</div>
          </Popover>
        )}
      </PageHeader>
      {shown && (
        <aside
          aria-label={name}
          className="absolute top-2 right-4 z-10 max-h-[calc(100%-1.5rem)] w-66 overflow-y-auto rounded-card bg-fill p-1.5"
        >
          {content}
        </aside>
      )}
    </>
  );
}
