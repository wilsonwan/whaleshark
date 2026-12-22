import { linksDescription } from "../links/words";
import { Check, Circle, CircleDot, Copy, Eye } from "lucide-react";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { contextLevel, contextPercent, ringShare } from "../agent-line/context";
import { gitStoreFor } from "../git/holder";
import { useGitSource } from "../git/source";
import { showView } from "../history/history";
import { useMachineName } from "../machines/name";
import { useCapabilities } from "../new-session/agents";
import { useSource, useSourceState } from "../sessions/data";
import type { PlanStep, Session } from "../sessions/model";
import { showToolsTab } from "../shell/tools-tab";
import { useEarlier, useFeed } from "../timeline/use-feed";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { count } from "../ui/count";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuCheckboxItem } from "../ui/Menu";
import { Revealed } from "../ui/Revealed";
import { useSavedSetting } from "../saved-settings/store";
import { latestPlan } from "./plan";

const blockTitles = {
  plan: "Plan",
  context: "Context",
  where: "Where it runs",
  started: "Started by",
  linked: "Linked",
};
type DetailBlock = keyof typeof blockTitles;
const detailBlocks = Object.keys(blockTitles) as DetailBlock[];

function BlockChoice({ block }: { block: DetailBlock }) {
  const [shown, show] = useSavedSetting(`details.${block}`);
  return (
    <MenuCheckboxItem checked={shown} onCheckedChange={show}>
      {blockTitles[block]}
    </MenuCheckboxItem>
  );
}

function Shown({ block, children }: { block: DetailBlock; children: ReactNode }) {
  const [shown] = useSavedSetting(`details.${block}`);
  return shown ? children : null;
}

function Block({ block, children }: { block: DetailBlock; children: ReactNode }) {
  return (
    <section aria-label={blockTitles[block]} className="flex flex-col gap-1.5 px-3 py-2.5">
      <h3 className="text-small font-semibold text-muted">{blockTitles[block]}</h3>
      {children}
    </section>
  );
}

const muted = (text: string) => <p className="text-small text-muted">{text}</p>;

const stepIcons: Record<PlanStep["state"], ReactNode> = {
  done: <Check aria-hidden className="size-3.5 text-done" />,
  doing: <CircleDot aria-hidden className="size-3.5 text-accent" />,
  todo: <Circle aria-hidden className="size-3.5 text-subtle" />,
};
const stepWords: Record<PlanStep["state"], string> = {
  done: "done",
  doing: "in progress",
  todo: "to do",
};

function PlanSteps({ steps }: { steps: readonly PlanStep[] }) {
  if (steps.length === 0) return muted("The plan is empty.");
  const done = steps.filter((step) => step.state === "done").length;
  return (
    <>
      <p className="text-small text-muted">
        {count(done)} of {count(steps.length)} done
      </p>
      <ul className="flex flex-col gap-1">
        {steps.map((step, index) => (
          <li
            key={index}
            aria-label={`${step.text}, ${stepWords[step.state]}`}
            className="flex items-start gap-2 text-small"
          >
            <span className="flex h-5 shrink-0 items-center">{stepIcons[step.state]}</span>
            <span
              className={cx(
                step.state === "done" && "text-muted line-through",
                step.state === "doing" && "font-medium",
              )}
            >
              <Revealed text={step.text} />
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

function PlanBlock({ session }: { session: Session }) {
  return (
    <Block block="plan">
      {session.plan ? <PlanSteps steps={session.plan} /> : <TimelinePlan session={session} />}
    </Block>
  );
}

function TimelinePlan({ session }: { session: Session }) {
  const { view, loadOlder } = useFeed(session.id);
  const { timeline, loadingOlder } = view;
  const plan = latestPlan(timeline.items);
  const { failed, retry } = useEarlier(timeline, loadingOlder, plan === null, loadOlder);
  let body: ReactNode;
  if (failed)
    body = (
      <div className="flex flex-col items-start gap-1.5">
        {muted("Could not read the earlier conversation.")}
        <Button onClick={retry}>Try again</Button>
      </div>
    );
  else if (plan === null && (!timeline.loaded || timeline.hasOlder))
    body = (
      <p role="status" className="text-small text-muted">
        Reading the plan…
      </p>
    );
  else if (plan === null) body = muted("No plan from this agent");
  else if (plan.kind === "unreadable") body = muted("The agent's plan could not be read.");
  else body = <PlanSteps steps={plan.steps} />;
  return body;
}

const barColours = { normal: "bg-accent", warning: "bg-appr-badge-fg", danger: "bg-error" };

function ContextBlock({ session }: { session: Session }) {
  const capabilities = useCapabilities(useSource(), session.agent);
  const { context } = session;
  const percent = contextPercent(context);
  let body: ReactNode;
  if (!capabilities.contextUsage) body = muted("This agent does not report its context.");
  else if (context === null || percent === null) body = muted("Not known yet");
  else
    body = (
      <>
        <div
          role="meter"
          aria-label="Context used"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.min(100, percent)}
          className="h-1.5 overflow-hidden rounded-full bg-line"
        >
          <div
            className={cx("h-full rounded-full", barColours[contextLevel(context)])}
            style={{ width: `${ringShare(context) * 100}%` }}
          />
        </div>
        <p className="text-small text-muted">
          {percent}% used: {count(context.used)} of {count(context.limit)} tokens
        </p>
      </>
    );
  return <Block block="context">{body}</Block>;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline gap-2 text-small">
      <dt className="w-20 shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 flex-1 wrap-anywhere">{children}</dd>
    </div>
  );
}

function WhereBlock({ session, branch }: { session: Session; branch?: string }) {
  const state = useSourceState();
  const project = state?.projects.find(
    (row) => row.id === session.project && row.machine === session.machine,
  );
  const store = gitStoreFor(useGitSource(), session.id, branch);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  useEffect(() => store.attach(), [store]);
  const status =
    snapshot.status.kind === "shown"
      ? snapshot.status.status
      : snapshot.status.kind === "failed"
        ? snapshot.status.lastShown
        : null;
  const folder = status?.folder ?? null;
  const shownBranch = status?.repository?.branch ?? session.worktree?.branch ?? null;
  const [copied, setCopied] = useState(false);
  const machineName = useMachineName(session.machine);
  return (
    <Block block="where">
      <dl className="flex flex-col gap-1">
        <Row label="Connection">
          <Revealed text={machineName} />
        </Row>
        <Row label="Project">
          <Revealed text={project?.name ?? "Unknown project"} />
        </Row>
        <Row label={session.worktree ? "Worktree" : "Folder"}>
          {folder ? <Revealed text={folder} /> : <span className="text-muted">Reading…</span>}
        </Row>
        {shownBranch ? (
          <Row label="Branch">
            <Revealed text={shownBranch} />
          </Row>
        ) : null}
      </dl>
      <div className="flex flex-wrap gap-1.5 pt-1">
        <Button onClick={() => showToolsTab("files")}>Show files</Button>
        <Button
          disabled={!folder}
          icon={<Copy />}
          onClick={() => {
            if (!folder) return;
            void navigator.clipboard.writeText(folder).then(
              () => setCopied(true),
              () => setCopied(false),
            );
          }}
        >
          {copied ? "Copied" : "Copy path"}
        </Button>
      </div>
    </Block>
  );
}

function StartedBlock({ session, schedule }: { session: Session; schedule: string }) {
  return (
    <Block block="started">
      <p className="text-small">
        An automation started this session.{" "}
        <button
          type="button"
          className="text-accent hover:underline"
          onClick={() => showView({ kind: "schedules", machine: session.machine, id: schedule })}
        >
          Show the automation
        </button>
      </p>
    </Block>
  );
}

const pullStates = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" };

function LinkedBlock({ session }: { session: Session }) {
  const { pullRequest: link, links } = session;
  const several = links && links.pulls > 1;
  if (!link && !several) return null;
  return (
    <Block block="linked">
      <p className="text-small">
        {several
          ? linksDescription(links)
          : `Pull request #${link!.number}, ${pullStates[link!.state]}`}
        .{" "}
        <button
          type="button"
          className="text-accent hover:underline"
          onClick={() => showToolsTab("pull-request")}
        >
          {several ? "Show the pull requests" : "Show the pull request"}
        </button>
      </p>
    </Block>
  );
}

export function DetailsView({ session, branch }: { session: Session; branch?: string }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 justify-end px-3">
        <Menu align="end" trigger={<IconButton label="Show in Details" icon={<Eye />} />}>
          {detailBlocks.map((block) => (
            <BlockChoice key={block} block={block} />
          ))}
        </Menu>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-line">
        <Shown block="plan">
          <PlanBlock session={session} />
        </Shown>
        <Shown block="context">
          <ContextBlock session={session} />
        </Shown>
        <Shown block="where">
          <WhereBlock session={session} branch={branch} />
        </Shown>
        <Shown block="started">
          {session.schedule && <StartedBlock session={session} schedule={session.schedule} />}
        </Shown>
        <Shown block="linked">
          <LinkedBlock session={session} />
        </Shown>
      </div>
    </div>
  );
}
