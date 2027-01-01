import { openAgentPicker, registerAgentPicker } from "./picker";
import { inSentence, useMachineName } from "../machines/name";
import { errorCode } from "@whaleshark/protocol";
import { useEffect, useId, useRef, useState } from "react";
import { useOfferedAgents, useKnownAgent, type AgentList } from "../new-session/agents";
import { canRun } from "../new-session/choose";
import { modeName, useSessionMode } from "../permissions";
import { noSwitchMode, switchBlock, switchMode } from "../sessions/agent-switch";
import {
  useConnection,
  useFromSource,
  useSource,
  type Agent,
  type ConnectionStatus,
  type SessionSource,
  type Session,
  appFailures,
  type Failure,
} from "../sessions";
import { Button } from "../ui/Button";
import { cut } from "../ui/cut";
import { Dialog } from "../ui/Dialog";
import { Revealed } from "../ui/Revealed";
import type { SelectItem } from "../ui/Select";
import { ComposerPicker } from "../new-session/ComposerPicker";
import { useModelList } from "../new-session/models";
import { useSelectAction } from "../ui/useSelectAction";
import { sessionDraft } from "../composer/drafts";
import { chosenModel, descriptionLimit, nameLimit, findModel, keptLevel } from "./choices";
import { UpdateAfter } from "../connection";

export function SwitchAgentButton({ session }: { session: Session }) {
  if (switchBlock(session)) return null;
  return (
    <Button size="small" onClick={() => openAgentPicker()}>
      Switch agent
    </Button>
  );
}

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
  if (
    !(list.status === "listed" && list.folder) &&
    !items.some((item) => item.value === session.agent)
  ) {
    const name = known?.name ?? session.agentName;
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

function failureMessage(failure: Failure, machine: string) {
  if (failure.code === errorCode.unknownMethod)
    return `The server on ${inSentence(machine)} is too old to switch agents.`;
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
  model: string | null;
  pending?: boolean;
  failure?: { message: string; code?: string };
}

function AncestorReference({ id }: { id: string }) {
  const source = useSource();
  useEffect(() => source.showReference(id), [source, id]);
  return null;
}

export function AgentPicker({ session }: { session: Session }) {
  const source = useSource();
  const connection = connectionId(useConnection());
  const machine = useMachineName(session.machine);
  const { list, reload } = useOfferedAgents(source, session.agent, session.project, "continue");
  const off =
    list.status === "listed" &&
    list.folder &&
    !list.agents.some((item) => item.id === session.agent);
  const known = useKnownAgent(source, session.agent);
  const [choice, setChoice] = useState<Choice>();
  const [notice, setNotice] = useState<{
    source: SessionSource;
    agent: string;
    from?: string;
    modelRefused?: boolean;
    message: string;
  }>();
  const target = useKnownAgent(source, choice?.to.id ?? "");
  const state = useFromSource((now) => (choice ? now : undefined));
  const picker = useId();
  const models = useModelList(source, session.agent, !!known?.capabilities.models);
  const permission = useSessionMode(session);
  const trigger = () => document.getElementById(picker);
  const action = useSelectAction(trigger);
  function changeModel(
    model: string | null,
    level: string | null,
    fast?: boolean,
    contextTier?: string,
  ) {
    const draft = sessionDraft(source, session.id);
    draft.update({ failure: null });
    const next = keptLevel(findModel(models.list, model), level);
    void action
      .run(() =>
        contextTier !== undefined
          ? source.setModel(session.id, model, next, undefined, undefined, contextTier)
          : fast === undefined
            ? source.setModel(session.id, model, next)
            : source.setModel(session.id, model, next, undefined, fast),
      )
      .then((outcome) => {
        if (!outcome.ok) draft.update({ failure: outcome.failure.message });
      });
  }
  const cancel = useRef<HTMLButtonElement>(null);
  const pending = !!choice?.pending;
  const items = options(list, session, known);
  const reason =
    connection === null
      ? `${machine} is not connected.`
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
  const unavailable =
    choice && list.status === "listed" && !list.agents.some((item) => item.id === choice.to.id);
  const disabled = !!unavailable || !!reason || !target || !canRun(target) || mode === null;
  if (notice) {
    if (
      notice.source !== source ||
      (notice.agent !== session.agent && notice.from !== session.agent) ||
      (notice.modelRefused && notice.agent === session.agent && session.model !== null)
    )
      setNotice(undefined);
    else if (notice.from && notice.agent === session.agent)
      setNotice({ ...notice, from: undefined });
  }
  if (choice && (choice.source !== source || choice.connection !== connection)) {
    if (pending && choice.source === source)
      setNotice({ source, agent: session.agent, message: uncertain });
    setChoice(undefined);
  } else if (
    choice &&
    !pending &&
    (unavailable ||
      choice.from !== session.agent ||
      !target ||
      choice.to.name !== target.name ||
      list.status === "failed")
  ) {
    if (choice.failure)
      setNotice({ source, agent: session.agent, message: choice.failure.message });
    setChoice(undefined);
  }

  function select(id: string, model: string | null) {
    if (reason || id === session.agent || list.status !== "listed") return;
    const to = list.agents.find((agent) => agent.id === id);
    if (to && canRun(to)) {
      setNotice(undefined);
      setChoice({ source, connection, from: session.agent, to, model: chosenModel(id, model) });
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
    if (outcome.ok && choice.model !== null) {
      const result = await source.setModel(session.id, choice.model, null);
      if (!result.ok)
        setNotice({
          source,
          agent: target.id,
          from: choice.from,
          modelRefused: true,
          message: `The agent switched, but the model did not change. ${cut(result.failure.message, descriptionLimit)}`,
        });
    }
    setChoice((active) => {
      if (active !== request) return active;
      if (outcome.ok) return undefined;
      return {
        ...choice,
        failure: {
          message: failureMessage(outcome.failure, machine),
          ...(outcome.failure.code !== undefined && { code: outcome.failure.code }),
        },
      };
    });
  }

  const label = (id: string) => items.find((item) => item.value === id)?.label ?? id;
  const next = choice && <Revealed controls text={label(choice.to.id)} />;
  return (
    <div className="flex min-w-36 flex-1 @max-[15rem]:min-w-28 flex-col">
      {Array.from(ancestors, (id) => (
        <AncestorReference key={id} id={id} />
      ))}
      <ComposerPicker
        register={registerAgentPicker}
        list={list}
        agent={off ? undefined : (known ?? undefined)}
        label={
          off
            ? session.agentName
            : known
              ? undefined
              : session.agentName !== session.agent
                ? session.agentName
                : (session.model ?? session.agent)
        }
        models={off ? { status: "listed", models: [] } : models.list}
        model={off ? null : chosenModel(session.agent, session.model)}
        level={session.thinkingLevel}
        mode={permission.mode}
        fast={!!session.fast}
        ultracode={!!session.ultracode}
        toggleUltracode={() => {
          const draft = sessionDraft(source, session.id);
          draft.update({ failure: null });
          void action
            .run(() =>
              source.setModel(session.id, session.model, session.thinkingLevel, !session.ultracode),
            )
            .then((outcome) => {
              if (!outcome.ok) draft.update({ failure: outcome.failure.message });
            });
        }}
        disabled={pending || connection === null || action.busy || permission.switching}
        retryAgents={reload}
        retryModels={models.reload}
        copilot={{ tier: session.contextTier, agent: session.copilotAgent }}
        sessionControls={{
          id: picker,
          session: session.id,
          name: session.agentName,
          switchReason: reason,
          switchAgent: select,
          changeModel,
          nextMode: permission.next,
          modeRefusal: permission.refusal,
          changeMode: permission.choose,
        }}
      />
      {notice?.agent === session.agent && (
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
            not resume.{" "}
            {choice?.model ? (
              <>The saved starting model will be used. The thinking level resets.</>
            ) : (
              <>The model and thinking level reset to {next}'s defaults.</>
            )}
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
          <>
            <p role="alert" className="text-error wrap-anywhere">
              <Revealed controls text={choice.failure.message} />
            </p>
            <UpdateAfter failure={choice.failure} machine={session.machine} />
          </>
        )}
      </Dialog>
    </div>
  );
}
