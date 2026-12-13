import { errorCode } from "@whaleshark/protocol";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useAgentList, useKnownAgent, type AgentList } from "../new-session/agents";
import { canRun } from "../new-session/choose";
import { modeName } from "../permissions/modes";
import { noSwitchMode, switchBlock, switchMode } from "../sessions/agent-switch";
import {
  useConnection,
  useSourceState,
  useSource,
  type Agent,
  type ConnectionStatus,
  type SessionSource,
} from "../sessions/data";
import type { Session } from "../sessions/model";
import { appFailures, type Failure } from "../sessions/project-actions";
import { Button } from "../ui/Button";
import { cut } from "../ui/cut";
import { Dialog } from "../ui/Dialog";
import { Revealed } from "../ui/Revealed";
import { Select, type SelectItem } from "../ui/Select";
import { Tooltip } from "../ui/Tooltip";
import { descriptionLimit, nameLimit } from "./choices";
import { registerAgentPicker } from "./picker";

function options(list: AgentList, session: Session, known: Agent | null) {
  const items: SelectItem<string>[] =
    list.status === "listed"
      ? list.agents.map((agent) => ({
          value: agent.id,
          label: cut(agent.name, nameLimit),
          disabled: !canRun(agent),
          detail: canRun(agent)
            ? undefined
            : cut(agent.message || "Agent unavailable", descriptionLimit),
        }))
      : [];
  if (!items.some((item) => item.value === session.agent)) {
    const name = list.status === "loading" ? (known?.name ?? session.agentName) : session.agent;
    items.push({ value: session.agent, label: cut(name, nameLimit), disabled: true });
  }
  const groups = new Map<string, SelectItem<string>[]>();
  for (const item of items) {
    const group = groups.get(item.label);
    if (group) group.push(item);
    else groups.set(item.label, [item]);
  }
  const collisions = Array.from(groups.values()).filter((group) => group.length > 1);
  for (const group of collisions) {
    for (const item of group) {
      item.label += " (" + item.value + ")";
      const conflict = groups.get(item.label);
      if (conflict?.length === 1) collisions.push(conflict);
    }
  }
  return items;
}

function connectionId(status: ConnectionStatus) {
  if (status.source === "sample") return "sample";
  return status.state.state === "connected" && status.live ? status.state.connection : null;
}

const uncertain =
  "The server did not reply. The agent may have switched. Check the session before trying again.";

function failureMessage(failure: Failure) {
  if (failure.code === errorCode.unknownMethod)
    return "This machine's server cannot switch agents. Update the server.";
  if (
    !failure.code &&
    (failure.message === appFailures.timeout ||
      failure.message === appFailures.connection_lost ||
      failure.message === appFailures.invalid)
  )
    return uncertain;
  return cut(failure.message, descriptionLimit);
}

interface Choice {
  source: SessionSource;
  connection: ReturnType<typeof connectionId>;
  from: string;
  to: Agent;
  pending?: boolean;
  failure?: string;
}

function AncestorReference({ id }: { id: string }) {
  const source = useSource();
  useEffect(() => source.showReference(id), [source, id]);
  return null;
}

export function AgentPicker({ session }: { session: Session }) {
  const source = useSource();
  const connection = connectionId(useConnection());
  const { list } = useAgentList(source);
  const known = useKnownAgent(source, session.agent);
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<Choice>();
  const [notice, setNotice] = useState<{ source: SessionSource; agent: string; message: string }>();
  const target = useKnownAgent(source, choice?.to.id ?? "");
  const state = useSourceState();
  const picker = useId();
  const description = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const pending = !!choice?.pending;
  const items = options(list, session, known);
  const reason =
    connection === null
      ? "This machine is not connected."
      : pending
        ? "Switching agent…"
        : (switchBlock(session)?.message ??
          (list.status === "failed"
            ? "Could not list the agents."
            : list.status === "loading"
              ? "Loading agents…"
              : undefined));
  const ancestors = new Set<string>();
  const mode =
    target &&
    switchMode(session, target, (id) => {
      ancestors.add(id);
      return state?.sessions.find((row) => row.id === id);
    });
  const disabled = !!reason || !target || !canRun(target) || mode === null;
  const trigger = () => document.getElementById(picker);
  useLayoutEffect(() => {
    if (reason) {
      setOpen(false);
      return;
    }
    return registerAgentPicker({
      source,
      session: session.id,
      open: () => {
        setOpen(true);
        return document.getElementById(picker);
      },
    });
  }, [reason, picker, source, session.id]);

  if (notice && (notice.source !== source || notice.agent !== session.agent)) setNotice(undefined);
  if (choice && (choice.source !== source || choice.connection !== connection)) {
    if (pending && choice.source === source)
      setNotice({ source, agent: session.agent, message: uncertain });
    setChoice(undefined);
  } else if (
    choice &&
    !pending &&
    (choice.from !== session.agent ||
      !target ||
      choice.to.name !== target.name ||
      list.status === "failed")
  ) {
    if (choice.failure) setNotice({ source, agent: session.agent, message: choice.failure });
    setChoice(undefined);
  }

  function select(id: string) {
    if (reason || id === session.agent || list.status !== "listed") return;
    const to = list.agents.find((agent) => agent.id === id);
    if (to && canRun(to)) {
      setNotice(undefined);
      setChoice({ source, connection, from: session.agent, to });
    }
  }

  async function submit() {
    if (!choice || disabled || !target || connectionId(source.getConnection()) !== connection)
      return;
    const current = source.getState()?.sessions.find((row) => row.id === session.id);
    if (!current || current.agent !== choice.from || switchBlock(current)) return;
    const request = { ...choice, pending: true, failure: undefined };
    setChoice(request);
    const outcome = await source.switchAgent(session.id, target.id);
    setChoice((active) => {
      if (active !== request) return active;
      if (outcome.ok) return undefined;
      return { ...choice, failure: failureMessage(outcome.failure) };
    });
  }

  const label = (id: string) => items.find((item) => item.value === id)?.label ?? id;
  const next = choice && <Revealed controls text={label(choice.to.id)} />;
  return (
    <>
      {Array.from(ancestors, (id) => (
        <AncestorReference key={id} id={id} />
      ))}
      <Tooltip content={reason ?? "Switch agent"} side="top">
        <div
          className="@container w-48 max-w-full min-w-0"
          tabIndex={reason ? 0 : undefined}
          aria-describedby={reason ? description : undefined}
        >
          <Select
            id={picker}
            aria-label="Agent"
            aria-busy={pending || list.status === "loading" || undefined}
            aria-describedby={reason ? description : undefined}
            items={items}
            value={session.agent}
            disabled={!!reason}
            open={open && !reason}
            onOpenChange={setOpen}
            onValueChange={select}
          />
          {reason && (
            <span className="sr-only" id={description}>
              {reason}
            </span>
          )}
        </div>
      </Tooltip>
      {notice && (
        <p role="alert" className="text-small text-error wrap-anywhere">
          <Revealed controls text={notice.message} />
        </p>
      )}
      <Dialog
        title={<>Switch to {next}?</>}
        open={!!choice}
        showClose={false}
        onOpenChange={(shown) => {
          if (!shown && !pending) setChoice(undefined);
        }}
        initialFocus={cancel}
        finalFocus={trigger}
        description={
          <span className="wrap-anywhere">
            The next message will carry a written record of the conversation to {next}. The old
            conversation with <Revealed controls text={label(choice?.from ?? session.agent)} /> will
            not resume. The model and thinking level reset to {next}'s defaults.
          </span>
        }
        footer={
          <>
            <Button ref={cancel} disabled={pending} onClick={() => setChoice(undefined)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={disabled}
              aria-busy={pending}
              onClick={() => void submit()}
            >
              Switch
            </Button>
          </>
        }
      >
        <p>
          Switching alone sends no message. The server checks permissions and may lower the mode or
          refuse the switch.
        </p>
        {mode === null && target && (
          <p className="wrap-anywhere">
            {next}
            {noSwitchMode}
          </p>
        )}
        {mode && mode !== session.mode && <p>The expected mode is {modeName(mode)}.</p>}
        {reason && !pending && <p>{reason}</p>}
        {target && !canRun(target) && (
          <p className="wrap-anywhere">
            <Revealed
              controls
              text={cut(target.message || "Agent unavailable", descriptionLimit)}
            />
          </p>
        )}
        {choice?.failure && (
          <p role="alert" className="text-error wrap-anywhere">
            <Revealed controls text={choice.failure} />
          </p>
        )}
      </Dialog>
    </>
  );
}
