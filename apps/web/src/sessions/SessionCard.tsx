import { ArrowLeftRight, Bot, CircleDot, FolderGit2, GitBranch, UserRound } from "lucide-react";
import type { ReactNode } from "react";
import { AgentMark } from "../agent-line";
import { directorySummary } from "../connection";
import { ConnectionIcon } from "../machines";
import { ProjectIcon } from "../projects";
import { cx } from "../ui/classes";
import type { ShownCard } from "../ui/hover-card";
import { HoverCard, HoverFact } from "../ui/HoverCard";
import { Revealed } from "../ui/Revealed";
import type { SourceMachine } from "./data";
import { useIssueLink } from "./issue-link";
import { rowSentence, TitleText } from "./look";
import { WatchedMark } from "../guests";
import { PinMark } from "./SessionRow";
import { waitingText } from "./StateMark";
import type { waitingBelow } from "./arrangement";
import type { Session } from "./model";
import { useOrigin } from "./Origin";
import { pullRequestLook } from "./pull-request-look";
import { linkedItemIcons, type LinkedItem } from "./linked-items";
import type { SessionFacts } from "./session-facts";

const maxLinks = 5;

function Linked({ item }: { item: LinkedItem }) {
  const Icon = linkedItemIcons[item.kind];
  return (
    <HoverFact icon={<Icon aria-hidden data-icon={item.state} className={item.color} />}>
      <span className="line-clamp-1">
        #{item.number} <Revealed text={item.title} />
      </span>
    </HoverFact>
  );
}

/** The one pull request and issue a session names itself, for a server that lists no links. */
function useOwnLinks(session: Session): ReactNode[] {
  const started = useIssueLink(session);
  const pull = pullRequestLook(session);
  return [
    pull && (
      <HoverFact key="pull" icon={<pull.Icon aria-hidden className={pull.color} />}>
        {pull.description.charAt(0).toUpperCase() + pull.description.slice(1)}
      </HoverFact>
    ),
    !session.links && started && (
      <HoverFact key="issue" icon={<CircleDot aria-hidden />}>
        Issue #{started.number}, {started.state}
      </HoverFact>
    ),
  ].filter(Boolean);
}

export interface SessionCardProps {
  session: Session;
  project: string;
  machine: SourceMachine | undefined;
  facts: SessionFacts | undefined;
  worktree: Session["worktree"];
  subagents: number;
  time: string;
  running: number;
  waiting: ReturnType<typeof waitingBelow>;
}

function CardContent({
  session,
  project,
  machine,
  facts,
  worktree,
  subagents,
  time,
  running,
  waiting,
}: SessionCardProps) {
  const launcher = useOrigin(session.startedBy, session.project);
  const own = useOwnLinks(session);
  const { text, tone } = rowSentence(session);
  const branch = worktree?.branch ?? facts?.branch;
  const model = facts?.model ?? session.model;
  const links = facts?.links;
  const summary = machine && directorySummary(machine);
  const earlier = session.earlierAgents ?? [];
  return (
    <>
      <span className="text-ui font-semibold wrap-anywhere">
        <span>
          <TitleText title={session.title} />
        </span>{" "}
        <span className="text-meta font-normal text-muted">{time}</span>
      </span>
      <span
        className={cx(
          "wrap-anywhere",
          tone === "asks" ? "text-appr-badge-fg" : tone === "failed" ? "text-error" : "text-muted",
        )}
      >
        <bdi>
          <Revealed text={text} />
        </bdi>
      </span>
      {waiting && (
        <HoverFact icon={<Bot aria-hidden />}>
          <span className="text-appr-badge-fg">
            <Revealed text={waitingText(waiting)} />
          </span>
        </HoverFact>
      )}
      {session.pinnedAt !== null && <HoverFact icon={<PinMark />}>Pinned</HoverFact>}
      <WatchedMark session={session.id} />
      <HoverFact
        icon={<ProjectIcon own project={session.project} name={project} size="size-3.5" />}
      >
        <Revealed text={project} />
      </HoverFact>
      {machine && (
        <HoverFact icon={<ConnectionIcon machine={machine.id} />}>
          <Revealed text={machine.name} />
          {summary && summary.tone !== "connected" && (
            <span className="text-muted">
              {" "}
              {summary.text.charAt(0).toLowerCase() + summary.text.slice(1)}
            </span>
          )}
        </HoverFact>
      )}
      {branch && (
        <HoverFact icon={worktree ? <FolderGit2 aria-hidden /> : <GitBranch aria-hidden />}>
          <Revealed text={branch} />
          {worktree && <span className="text-muted"> worktree</span>}
        </HoverFact>
      )}
      <HoverFact icon={<AgentMark agent={session.agent} size="size-3.5" />}>
        {model && (
          <>
            <Revealed text={model} />{" "}
          </>
        )}
        <span className={model ? "text-muted" : undefined}>
          <Revealed text={session.agentName} />
        </span>
      </HoverFact>
      {earlier.length > 0 && (
        <HoverFact icon={<ArrowLeftRight aria-hidden />}>
          <span className="text-muted">
            Before: <Revealed text={earlier.map(({ name }) => name).join(", ")} />
          </span>
        </HoverFact>
      )}
      {launcher && (
        <HoverFact icon={<UserRound aria-hidden />}>
          Started by <bdi>{launcher.name}</bdi>
        </HoverFact>
      )}
      {subagents > 0 && (
        <HoverFact icon={<Bot aria-hidden />}>
          {subagents} {subagents === 1 ? "subagent" : "subagents"}
          {running > 0 && `, ${running} running`}
        </HoverFact>
      )}
      {(links?.length || own.length > 0) && (
        <span className="mt-1 flex flex-col gap-1.5 border-t border-line pt-2">
          {links?.length && session.links && session.links.pulls > 1 ? own : null}
          {links?.length
            ? links
                .slice(0, maxLinks)
                .map((item) => (
                  <Linked
                    key={`${item.kind === "issue"}:${item.number}:${item.title}`}
                    item={item}
                  />
                ))
            : own}
          {links && links.length > maxLinks && (
            <HoverFact icon={null}>
              <span className="text-muted">and {links.length - maxLinks} more</span>
            </HoverFact>
          )}
        </span>
      )}
    </>
  );
}

/** Everything about the session under the pointer, beside its row. The row's description says the same. */
export function SessionCard({
  shown,
  onStay,
  onLeave,
  ...content
}: SessionCardProps & { shown: ShownCard; onStay: () => void; onLeave: () => void }) {
  return (
    <HoverCard shown={shown} onStay={onStay} onLeave={onLeave}>
      <CardContent {...content} />
    </HoverCard>
  );
}
