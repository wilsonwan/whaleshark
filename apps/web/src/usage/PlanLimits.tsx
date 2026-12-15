import { AgentMark } from "../agent-line/AgentMark";
import { Clock } from "lucide-react";
import { plainText } from "../git/paths";
import type { AgentLimits } from "@whaleshark/protocol";
import { useEffect, useRef, useState } from "react";
import { useAgentList } from "../new-session/agents";
import type { Agent } from "../sessions/data";
import { messageTime } from "../timeline/time";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { duration, resetTime, usable } from "./LimitStop";
import { type Usage, useUsage } from "./usage";

export interface Target {
  usage: Usage;
  name: string;
  connection: number;
  session?: string;
}

export function ResetButton({ target, id }: { target: Target; id: string }) {
  const { usage } = target;
  useUsage(usage);
  const { list } = useAgentList(usage.source);
  const agent = list.status === "listed" && list.agents.find((row) => row.id === id);
  const entry = agent && usage.offer(agent);
  if (!agent || !entry) return null;
  return <ConfirmReset target={target} agent={agent} entry={entry} />;
}

function ConfirmReset({
  target,
  agent,
  entry,
}: {
  target: Target;
  agent: Agent;
  entry: AgentLimits;
}) {
  const { usage, name, connection } = target;
  const [confirmation, setConfirmation] = useState<{
    agent: Agent;
    entry: AgentLimits;
    name: string;
    connection: number;
  }>();
  const cancel = useRef<HTMLButtonElement>(null);
  const pending = usage.spends.get(agent.id)?.state === "pending";
  const current =
    confirmation?.entry === entry &&
    confirmation.agent === agent &&
    confirmation.name === name &&
    confirmation.connection === connection &&
    !pending;
  const label = `Use banked reset (${entry.limits?.banked})`;
  return (
    <Dialog
      trigger={
        <Button disabled={pending} aria-label={`${label} for ${plainText(agent.name)} on ${name}`}>
          {label}
        </Button>
      }
      title="Use banked reset"
      description={`Spend one banked reset of ${plainText(agent.name)} on ${name}? This cannot be undone.`}
      open={current}
      onOpenChange={(open) =>
        setConfirmation(open ? { agent, entry, name, connection } : undefined)
      }
      initialFocus={cancel}
      footer={
        <>
          <DialogClose>
            <Button ref={cancel}>Cancel</Button>
          </DialogClose>
          <Button
            variant="primary"
            onClick={() => {
              setConfirmation(undefined);
              if (current) void usage.spend(agent, entry, target);
            }}
          >
            Spend
          </Button>
        </>
      }
    />
  );
}

function Reading({
  agent,
  entry,
  target,
  now,
}: {
  agent: Agent;
  entry?: AgentLimits;
  target: Target;
  now: number;
}) {
  if (!agent.capabilities.limits || entry?.state === "missing") return null;
  if (!entry) return null;
  const { limits, state, message, readAt } = entry;
  return (
    <>
      {state === "waiting" && (
        <span role="status" className="text-muted">
          <Clock className="size-3.5" />
          <span className="sr-only">Reading…</span>
        </span>
      )}
      {state === "failed" && (
        <p role="alert">{message ? plainText(message) : "Could not read plan limits."}</p>
      )}

      {limits && (
        <>
          <p className="text-muted">
            {state !== "ok" && <strong>Previous reading </strong>}
            {limits.plan && <span>{plainText(limits.plan)} </span>}
            {usable(readAt) && <span>Read at {messageTime(readAt, now)}</span>}
          </p>
          {limits.windows.map(({ id, label, scope, lengthMs, percentUsed, resetsAt }, index) => (
            <div key={JSON.stringify([id, index])} className="flex w-full flex-col gap-1">
              <p>
                {plainText(
                  [label, scope, lengthMs && duration(lengthMs)].filter(Boolean).join(" · "),
                )}
              </p>
              {percentUsed === null ? (
                <span aria-label="Not reported" className="text-muted">
                  —
                </span>
              ) : (
                <div className="flex items-center gap-2">
                  <progress
                    aria-label={`${target.name}, ${plainText(agent.name)}, ${plainText(label)}`}
                    aria-valuenow={percentUsed}
                    value={percentUsed}
                    max={100}
                    className="min-w-0 flex-1 accent-current text-muted"
                  />
                  {percentUsed}%{" "}
                  {percentUsed === 100 && <Badge variant="approval">Limit reached</Badge>}
                </div>
              )}
              <p className="text-small text-muted">{resetTime(resetsAt, now)}</p>
            </div>
          ))}
        </>
      )}
      <ResetButton target={target} id={agent.id} />
    </>
  );
}

export function PlanLimits({ target, now }: { target: Target; now: number }) {
  const { usage, connection } = target;
  useUsage(usage);
  const { list, reload } = useAgentList(usage.source);
  useEffect(() => usage.show(connection), [usage, connection]);
  const failure = usage.failure;
  return (
    <>
      {list.status === "loading" && <p role="status">Loading agents…</p>}
      {list.status === "failed" && (
        <p role="alert">
          {plainText(list.message)} <Button onClick={reload}>Retry</Button>
        </p>
      )}
      {failure && (
        <p role="alert">
          {failure.code === "unknown_method" ? (
            "This machine's server is too old for plan limits"
          ) : (
            <>
              {plainText(failure.message)}{" "}
              <Button onClick={() => void usage.read(true)}>Retry</Button>
            </>
          )}
        </p>
      )}
      {usage.loading && (
        <span role="status" className="text-muted">
          <Clock className="size-3.5" />
          <span className="sr-only">Reading…</span>
        </span>
      )}

      {list.status === "listed" &&
        list.agents.map((agent) => {
          const spend = usage.spends.get(agent.id);
          return (
            <section
              key={agent.id}
              aria-label={plainText(agent.name)}
              className="flex flex-col items-start gap-1 py-1.5"
            >
              <h5
                className={
                  "flex items-center gap-2 font-medium " +
                  (!agent.capabilities.limits || !usage.entries.get(agent.id)?.limits
                    ? "text-muted grayscale"
                    : "")
                }
              >
                <AgentMark agent={agent.id} />
                {plainText(agent.name)}
              </h5>
              {spend && (
                <p role="status">
                  {spend.state === "pending"
                    ? "Spending a banked reset…"
                    : plainText(spend.message)}
                  {spend.state === "uncertain" && (
                    <Button onClick={() => void usage.read(true)}>Retry</Button>
                  )}
                </p>
              )}
              {usage.currentReading(agent.id) && (
                <Reading
                  target={target}
                  agent={agent}
                  entry={usage.entries.get(agent.id)}
                  now={now}
                />
              )}
            </section>
          );
        })}
    </>
  );
}
