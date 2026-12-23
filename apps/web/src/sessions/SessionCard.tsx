import { PreviewCard } from "@base-ui/react/preview-card";
import { ArrowLeftRight, Bot, CircleDot, FolderGit2, GitBranch, UserRound } from "lucide-react";
import type { ReactNode } from "react";
import { AgentMark } from "../agent-line";
import { directorySummary } from "../connection";
import { ConnectionIcon } from "../machines";
import { ProjectIcon } from "../projects";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import type { SourceMachine } from "./data";
import type { ShownCard } from "./hover-card";
import { useIssueLink } from "./issue-link";
import { sentenceOf, TitleText } from "./look";
import type { Session, SummaryKind } from "./model";
import { useOrigin } from "./Origin";
import { pullRequestLook } from "./pull-request-look";
import { linkedItemIcons, type LinkedItem } from "./linked-items";
import type { SessionFacts } from "./session-facts";

const maxLinks = 5;

function Fact({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-start gap-2">
      <span className="grid h-[1.4em] w-4 shrink-0 place-items-center text-muted [&_svg]:size-3.5">
        {icon}
      </span>
      <span className="min-w-0 flex-1 wrap-anywhere">{children}</span>
    </span>
  );
}

function Linked({ item }: { item: LinkedItem }) {
  const Icon = linkedItemIcons[item.kind];
  return (
    <Fact icon={<Icon aria-hidden data-icon={item.state} className={item.color} />}>
      <span className="line-clamp-1">
        #{item.number} <Revealed text={item.title} />
      </span>
    </Fact>
  );
}

/** The one pull request and issue a session names itself, for a server that lists no links. */
function useOwnLinks(session: Session): ReactNode[] {
  const started = useIssueLink(session);
  const pull = pullRequestLook(session);
  return [
    pull && (
      <Fact key="pull" icon={<pull.Icon aria-hidden className={pull.color} />}>
        {pull.description.charAt(0).toUpperCase() + pull.description.slice(1)}
      </Fact>
    ),
    !session.links && started && (
      <Fact key="issue" icon={<CircleDot aria-hidden />}>
        Issue #{started.number}, {started.state}
      </Fact>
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
  waiting: SummaryKind | undefined;
}

function CardContent({
  session,
  project,
  machine,
  facts,
  worktree,
  subagents,
  waiting,
}: SessionCardProps) {
  const launcher = useOrigin(session.startedBy, session.project);
  const own = useOwnLinks(session);
  const { text, tone } = sentenceOf(session, waiting);
  const branch = worktree?.branch ?? facts?.branch;
  const model = facts?.model ?? session.model;
  const links = facts?.links;
  const summary = machine && directorySummary(machine);
  const earlier = session.earlierAgents ?? [];
  return (
    <>
      <span className="text-ui font-semibold wrap-anywhere">
        <TitleText title={session.title} />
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
      <Fact
        icon={<ProjectIcon project={session.project} name={project} size="size-3.5" quiet awake />}
      >
        <Revealed text={project} />
      </Fact>
      {machine && (
        <Fact icon={<ConnectionIcon machine={machine.id} />}>
          <Revealed text={machine.name} />
          {summary && summary.tone !== "connected" && (
            <span className="text-muted">
              {" "}
              {summary.text.charAt(0).toLowerCase() + summary.text.slice(1)}
            </span>
          )}
        </Fact>
      )}
      {branch && (
        <Fact icon={worktree ? <FolderGit2 aria-hidden /> : <GitBranch aria-hidden />}>
          <Revealed text={branch} />
          {worktree && <span className="text-muted"> worktree</span>}
        </Fact>
      )}
      <Fact icon={<AgentMark agent={session.agent} size="size-3.5" />}>
        {model && (
          <>
            <Revealed text={model} />{" "}
          </>
        )}
        <span className={model ? "text-muted" : undefined}>
          <Revealed text={session.agentName} />
        </span>
      </Fact>
      {earlier.length > 0 && (
        <Fact icon={<ArrowLeftRight aria-hidden />}>
          <span className="text-muted">
            Before: <Revealed text={earlier.map(({ name }) => name).join(", ")} />
          </span>
        </Fact>
      )}
      {launcher && (
        <Fact icon={<UserRound aria-hidden />}>
          Started by <bdi>{launcher.name}</bdi>
        </Fact>
      )}
      {subagents > 0 && (
        <Fact icon={<Bot aria-hidden />}>
          {subagents} {subagents === 1 ? "subagent" : "subagents"}
        </Fact>
      )}
      {(links?.length || own.length > 0) && (
        <span className="mt-1 flex flex-col gap-1.5 border-t border-line pt-2">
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
            <Fact icon={null}>
              <span className="text-muted">and {links.length - maxLinks} more</span>
            </Fact>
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
    <PreviewCard.Root open>
      <PreviewCard.Portal>
        <PreviewCard.Positioner
          anchor={shown.anchor}
          side="right"
          align="start"
          sideOffset={12}
          collisionPadding={8}
          className="z-50"
        >
          <PreviewCard.Popup
            aria-hidden
            data-session-card={shown.id}
            onPointerEnter={onStay}
            onPointerLeave={onLeave}
            className="floating-layer flex w-75 max-w-[calc(100vw-1rem)] flex-col gap-1.5 rounded-card p-3.5 text-small"
          >
            <CardContent {...content} />
          </PreviewCard.Popup>
        </PreviewCard.Positioner>
      </PreviewCard.Portal>
    </PreviewCard.Root>
  );
}
