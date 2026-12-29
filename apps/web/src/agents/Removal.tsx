import { useEffect, useState, type RefObject } from "react";
import { AgentMark } from "../agent-line/AgentMark";
import type { Agent } from "../sessions";
import { listNames, SettingsGroup, useTargetSetting, type SettingsTarget } from "../settings";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { ConfirmRemoval } from "../ui/Dialog";
import { isRemoved, turned } from "./details";
import { leaveAgent, openAgentSettings } from "./open";
import { agentPreferences } from "./preferences";

/** An agent as one computer has it. */
export type AgentCopy = SettingsTarget & { agent: Agent };

/** The agent of a page for several computers, by the person's name for it where one gives that. */
export const shownAgent = (copies: readonly AgentCopy[]) =>
  (copies.find(({ agent }) => agent.usualName !== undefined) ?? copies[0]!).agent;

export const isDefaultOn = ({ settings }: SettingsTarget, agent: string) =>
  settings?.newSessionAgent?.agent === agent;

export const startsWithIt = "New sessions start with it. Choose another in Sessions first.";

/** Whether the agent stands among the removed ones: it is one wherever its program is installed. */
export function isRemovedFrom(copies: readonly AgentCopy[]) {
  const installed = copies.filter(({ agent }) => agent.state !== "missing");
  return (installed.length > 0 ? installed : copies).every(({ settings, agent }) =>
    isRemoved(settings, agent.id),
  );
}

/** Turns an agent on or off, or takes it out of the list, on each of the computers. */
function usePower(copies: readonly SettingsTarget[], agent: string) {
  const state = useTargetSetting(agentPreferences, copies, false, false, true);
  return {
    disabled: state.disabled,
    failure: state.failure,
    turn: (to: Parameters<typeof turned>[2]) =>
      state.write({ agentPreferences: {} }, ({ settings }) =>
        turned(agentPreferences.read(settings!), agent, to),
      ),
  };
}

/** Takes an agent that Whaleshark knows by itself out of the list on one computer. */
export function RemoveAgent({ copy, on = "" }: { copy: AgentCopy; on?: string }) {
  const { agent, settings } = copy;
  const { disabled, turn } = usePower([copy], agent.id);
  if (
    agent.acp ||
    agent.state === "missing" ||
    !settings?.agentDetails ||
    !settings.agentPreferences ||
    isRemoved(settings, agent.id)
  )
    return null;
  const isDefault = isDefaultOn(copy, agent.id);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <ConfirmRemoval
        trigger={
          <Button variant="quiet" className="-ml-4" disabled={disabled || isDefault}>
            Remove{on}
          </Button>
        }
        title={`Remove ${agent.name}?`}
        action="Remove agent"
        onConfirm={() =>
          void turn("removed").then((taken) => {
            if (taken) leaveAgent();
          })
        }
      >
        <p>
          It leaves the list and all pickers{on || " on this computer"}, and nothing new starts with
          it. The program, its sign-in, your settings for it and your conversations stay. You can
          add it back at any time.
        </p>
      </ConfirmRemoval>
      {isDefault && <p className="text-small text-muted">{startsWithIt}</p>}
    </div>
  );
}

/** Says on the page of a removed agent that it was removed, and brings it back. */
export function RemovedNotice({
  copies,
  on = "",
  combined = false,
}: {
  copies: readonly AgentCopy[];
  /** Where, when the page has several computers. */
  on?: string;
  /** Whether it is for all of the copies on a page of several computers. */
  combined?: boolean;
}) {
  const { agent } = copies[0]!;
  const from = combined ? ` on ${listNames(copies.map(({ name }) => name))}` : on;
  const { disabled, turn } = usePower(copies, agent.id);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <p className="min-w-40 flex-1 text-small text-muted">
        You removed this agent{from || " from this computer"}. Its program and your conversations
        are still there.
      </p>
      <Button disabled={disabled} onClick={() => void turn("on")}>
        Add back{on}
      </Button>
    </div>
  );
}

/** The agents the person removed, each with what brings it back. */
export function RemovedAgents({
  rows,
  list,
  machine,
  combined = false,
}: {
  rows: readonly (readonly AgentCopy[])[];
  /** Holds the rows of all agents. Focus goes to the one that is back. */
  list: RefObject<HTMLElement | null>;
  /** The computer whose page a row opens. */
  machine?: string | undefined;
  /** Whether the list is of several computers, whose rows are smaller. */
  combined?: boolean;
}) {
  const [returned, setReturned] = useState<string | null>(null);
  const isBack = returned !== null && !rows.some(([copy]) => copy!.agent.id === returned);
  useEffect(() => {
    if (!isBack) return;
    setReturned(null);
    if (document.activeElement === document.body)
      list.current
        ?.querySelector<HTMLElement>(`[data-agent-focus="${CSS.escape(returned!)}"]`)
        ?.focus();
  }, [isBack, returned, list]);
  if (rows.length === 0) return null;
  return (
    <SettingsGroup title="Removed">
      {rows.map((copies) => (
        <RemovedRow
          key={copies[0]!.agent.id}
          copies={copies}
          machine={machine}
          combined={combined}
          onReturn={setReturned}
        />
      ))}
    </SettingsGroup>
  );
}

function RemovedRow({
  copies,
  machine,
  combined,
  onReturn,
}: {
  copies: readonly AgentCopy[];
  machine: string | undefined;
  combined: boolean;
  onReturn: (agent: string) => void;
}) {
  const agent = shownAgent(copies);
  const removed = copies.filter(({ settings }) => isRemoved(settings, agent.id));
  const { disabled, failure, turn } = usePower(removed, agent.id);
  return (
    <div
      role="group"
      aria-label={agent.name}
      className={cx(
        "relative flex min-h-13 flex-wrap items-center justify-end gap-x-3 gap-y-1.5 rounded-row py-2 pr-3.5 transition-colors hover:bg-hover",
        combined ? "pl-6.5" : "pl-3.5",
      )}
    >
      <AgentMark agent={agent.id} size={combined ? "size-4" : "size-5.5"} />
      <button
        type="button"
        data-agent-focus={agent.id}
        onClick={() => openAgentSettings(agent.id, machine)}
        className="min-w-32 flex-1 text-left wrap-anywhere text-muted outline-none after:absolute after:inset-0 after:rounded-row focus-visible:after:outline-2 focus-visible:after:outline-accent"
      >
        {agent.name}
      </button>
      <Button
        size="small"
        className="relative"
        aria-label={`Add back ${agent.name}`}
        disabled={disabled}
        onClick={() => {
          onReturn(agent.id);
          void turn("on");
        }}
      >
        Add back
      </Button>
      {failure && (
        <p role="alert" className="relative basis-full text-small whitespace-pre-line text-error">
          {failure}
        </p>
      )}
    </div>
  );
}
