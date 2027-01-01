import { CustomLimits } from "./CustomLimits";
import { AddAgent, CustomActions } from "./AddAgent";
import { useUpdateAll } from "./UpdateAll";
import { agentUpdatesFeature, agentUpdateChecksFeature } from "@whaleshark/protocol";
import { EditingComputer, useEveryTarget } from "../settings";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ConnectionNotice } from "../connection";
import { localMachine } from "../desktop/server";
import { useCapabilities } from "../new-session";
import { inSentence, useMachineName } from "../machines/name";
import { useAgentList, useListAgentsWhenShown } from "../new-session/agents";
import {
  ready,
  hasFeature,
  SourceProvider,
  useConnection,
  useSource,
  type Agent,
  type SessionSource,
} from "../sessions";
import { useScope } from "../settings/scope";
import { SettingsGroup, SettingsPageBody } from "../settings/SettingsGroup";
import { AgentMark } from "../agent-line/AgentMark";
import { ArrowLeft, ChevronRight, Ellipsis } from "lucide-react";
import { useSetting } from "../settings/setting";
import { AgentDetail, ShownModels, useProviderCount } from "./AgentDetail";
import { openAgentSettings, leaveAgent, useAgentsPlace, wayBack } from "./open";
import { isRemoved, turned } from "./details";
import { LookRows } from "./LookRows";
import { agentPreferences, isOff } from "./preferences";
import {
  isDefaultOn,
  RemoveAgent,
  RemovedAgents,
  RemovedNotice,
  startsWithIt,
  type AgentCopy,
} from "./Removal";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem } from "../ui/Menu";
import { Automatic, ComputerAgents, OfflineComputers, ownsModels } from "./ComputerAgents";
import { SetupDialog, type Selection } from "./SetupDialog";
import type { Setups } from "./runs";
import { UpdateMark } from "./ReleaseStatus";
import { explanation, offers, stateWords, versionPair, optionalUpdate } from "./setup";
import { InstallNote } from "./InstallNote";
import { checkAgent, SetupActions } from "./SetupActions";
import { setupsOf } from "./setups";

export function AgentsPage({ inUse }: { inUse?: string }) {
  const source = useSource();
  const { machines, several } = useScope();
  const place = useAgentsPlace();
  const targets = useEveryTarget();
  const online = targets.filter((t) => ready(t.connection));
  const [combined, setCombined] = useState(false);
  const [editing, edit] = useState<SessionSource[]>([]);
  const pinned = online.find((t) => editing.includes(t.source));
  const away = several ? targets.filter((t) => !ready(t.connection)) : [];
  const requestedAway = place.agent !== null && away.some((t) => t.machine === place.machine);
  const models = useCapabilities(online[0]?.source ?? source, place.agent ?? "").models;
  const sharedModels = models && online[0] && !ownsModels(online[0]);
  const showCombined =
    editing.length > 0
      ? combined
      : requestedAway || (several && (online.length !== 1 || !!sharedModels));
  if (combined !== showCombined) setCombined(showCombined);
  const id = machines[0]?.id ?? inUse;
  const target = pinned?.source ?? online[0]?.source ?? ((id && source.forMachine?.(id)) || source);
  return (
    <EditingComputer value={edit}>
      {place.agent === null && <AddAgent computers={targets} />}
      {showCombined ? (
        <ComputerAgents />
      ) : (
        <SourceProvider key={target.routeKey ?? ""} source={target}>
          <OfflineComputers away={away} />
          <Listing />
          <Agents agent={place.agent} focus={place.focus} counted />
        </SourceProvider>
      )}
      {place.agent === null && <CustomLimits />}
    </EditingComputer>
  );
}

function Listing() {
  useListAgentsWhenShown(useSource(), "agents");
  return null;
}

/**
 * The agents of the source's connection, or with `agent` the page of that one. With `counted`, it
 * asks the agents for their models, to say how many are shown.
 */
export function Agents({
  agent = null,
  focus = null,
  counted = false,
}: {
  agent?: string | null;
  focus?: string | null;
  counted?: boolean;
}) {
  const source = useSource();
  const connection = useConnection();
  const server = connection.source === "server" ? connection : null;
  const name = useMachineName(server?.state.machine ?? source.machineId ?? localMachine);
  if (server?.state.state === "no-machine") return <p>Choose a connection to see its agents.</p>;
  const machine = server?.state.machine ?? "";
  const setups = setupsOf(source, machine);
  return (
    <AgentList
      key={machine}
      setups={setups}
      name={inSentence(name ?? machine)}
      page={agent}
      focus={focus}
      counted={counted}
    />
  );
}

function AgentList({
  setups,
  name,
  page,
  focus,
  counted,
}: {
  setups: Setups;
  name: string;
  page: string | null;
  focus: string | null;
  counted: boolean;
}) {
  useSyncExternalStore(setups.subscribe, setups.snapshot, setups.snapshot);
  const { source } = setups;
  const connection = useConnection();
  const connecting = connection.source === "server" && connection.state.state === "connecting";
  const { list, reload } = useAgentList(source);
  const [selection, select] = useState<Selection | null>(null);
  const targets = useEveryTarget();
  const preferences = useSetting(agentPreferences, true);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus === null || document.activeElement !== document.body) return;
    root.current?.querySelector<HTMLElement>(`[data-agent-focus="${CSS.escape(focus)}"]`)?.focus();
  }, [focus]);

  const agents = list.status === "listed" ? list.agents : [];
  const updates = useUpdateAll(setups, agents);
  const listed = agents.find((agent) => agent.id === page);
  const [lastShown, setLastShown] = useState(listed);
  if (listed && listed !== lastShown) setLastShown(listed);
  const isListKnown = setups.status !== "offline" && list.status === "listed";
  const shown = listed ?? (!isListKnown && lastShown?.id === page ? lastShown : undefined);
  const open = (agent: Agent) => openAgentSettings(agent.id, source.machineId);
  const here = targets.find((target) => target.source === source);
  const copyOf = (agent: Agent) => here && { ...here, agent };
  const row = (agent: Agent) => (
    <AgentRow
      key={agent.id}
      agent={agent}
      off={isOff(preferences.value?.agentPreferences, agent.id)}
      counted={counted}
      onOpen={() => open(agent)}
      actions={<SetupActions agent={agent} agents={agents} setups={setups} select={select} />}
      note={
        <InstallNote
          agent={agent}
          setups={setups}
          className="relative basis-full pl-8.5 empty:hidden"
        />
      }
    />
  );
  const failure = list.status === "failed" && (
    <div role="alert">
      {list.message} <Button onClick={reload}>Try again</Button>
    </div>
  );
  const connectionNotice = (
    <div className="-mx-2 empty:hidden">
      <ConnectionNotice hasData={false} />
    </div>
  );
  function content() {
    if (shown)
      return (
        <div className="flex flex-col gap-6">
          {setups.status === "offline" ? connectionNotice : failure}
          <AgentHeader
            agent={shown}
            copy={copyOf(shown)}
            preferences={preferences}
            setups={setups}
            select={select}
            actions={<SetupActions agent={shown} agents={agents} setups={setups} select={select} />}
          />
          <InstallNote agent={shown} setups={setups} />
          <LookRows key={`look ${shown.id}`} agent={shown} agents={agents} targets={targets} />
          <CustomActions agent={shown} setups={setups} select={select} />
          {here && <RemoveAgent copy={{ ...here, agent: shown }} />}
          <AgentDetail key={shown.id} agent={shown} preferences={preferences} />
        </div>
      );
    if (setups.status === "offline")
      return (
        <div className="flex flex-col gap-3">
          <p>{connecting ? `Connecting to ${name}…` : `Connect to ${name} to see its agents.`}</p>
          {connectionNotice}
        </div>
      );
    if (list.status === "loading") return <p role="status">Loading agents…</p>;
    if (failure) return failure;
    if (page !== null) return <p>{name} does not list this agent.</p>;
    const supported =
      hasFeature(connection, agentUpdatesFeature) ||
      hasFeature(connection, agentUpdateChecksFeature);
    const removed = agents.filter((agent) => isRemoved(here?.settings, agent.id));
    const kept = agents.filter((agent) => !removed.includes(agent));
    const missing = kept.filter((agent) => agent.state === "missing");
    const installed = kept.filter((agent) => agent.state !== "missing");
    const cards =
      installed.length === 0 && removed.length === 0 && missing.length > 0 ? (
        <section aria-label="No agents installed yet" className="flex flex-col gap-5 pt-3">
          <div className="text-center">
            <h3 className="text-title">No agents installed yet</h3>
            <p className="text-muted">
              Install at least one. It uses the account you already have.
            </p>
          </div>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-2.5">
            {missing.map((agent) => (
              <AgentCard
                key={agent.id}
                agent={agent}
                onOpen={() => open(agent)}
                actions={
                  <SetupActions
                    agent={agent}
                    agents={agents}
                    setups={setups}
                    select={select}
                    look="card"
                  />
                }
                note={
                  <InstallNote
                    agent={agent}
                    setups={setups}
                    look="card"
                    className="relative self-stretch"
                  />
                }
              />
            ))}
          </ul>
        </section>
      ) : null;
    return (
      <SettingsPageBody>
        {supported && (
          <SettingsGroup>
            <Automatic
              computers={targets.filter((t) => t.source === source)}
              away={targets.filter((t) => !ready(t.connection))}
            />
          </SettingsGroup>
        )}
        {cards ?? (
          <>
            {installed.length > 0 && (
              <SettingsGroup label="Installed" actions={updates}>
                {installed.map(row)}
              </SettingsGroup>
            )}
            {missing.length > 0 && (
              <SettingsGroup title="Not installed">{missing.map(row)}</SettingsGroup>
            )}
            <RemovedAgents
              rows={removed.flatMap((agent) => (here ? [[{ ...here, agent }]] : []))}
              list={root}
              machine={source.machineId}
            />
          </>
        )}
      </SettingsPageBody>
    );
  }
  return (
    <div ref={root} className="flex flex-col gap-3">
      {page !== null && (
        <button
          type="button"
          data-agent-focus={wayBack}
          onClick={leaveAgent}
          className="-ml-2 flex h-8 items-center gap-2 self-start rounded-row px-2 text-small font-medium hover:bg-hover"
        >
          <ArrowLeft aria-hidden className="size-4" />
          Back to agents
        </button>
      )}
      {setups.status !== "offline" && setups.error && !selection && (
        <div role="alert" className="flex items-center gap-2 text-small text-error wrap-anywhere">
          {setups.error}
          <Button onClick={setups.refresh}>Try again</Button>
        </div>
      )}
      {content()}
      {selection && (
        <SetupDialog
          key={selection.run?.summary.id ?? selection.action}
          setups={setups}
          selection={selection}
          machine={name}
          select={select}
          list={list}
          reload={reload}
        />
      )}
    </div>
  );
}

/** The name of an agent as the control that opens its page. It covers the `relative` parent. */
function AgentLink({
  agent,
  onOpen,
  children,
}: {
  agent: Agent;
  onOpen: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-agent-focus={agent.id}
      onClick={onOpen}
      className="min-w-0 text-left outline-none after:absolute after:inset-0 after:rounded-row focus-visible:after:outline-2 focus-visible:after:outline-accent"
    >
      {children}
    </button>
  );
}

function AgentRow({
  agent,
  off,
  counted,
  onOpen,
  actions,
  note,
}: {
  agent: Agent;
  off: boolean;
  counted: boolean;
  onOpen: () => void;
  actions: ReactNode;
  note: ReactNode;
}) {
  const missing = agent.state === "missing";
  const said = missing ? null : explanation(agent);
  return (
    <div
      role="group"
      aria-label={agent.name}
      className="relative flex min-h-13 flex-wrap items-center justify-end gap-x-3 gap-y-1.5 rounded-row px-3.5 py-2 transition-colors hover:bg-hover"
    >
      <AgentMark agent={agent.id} size="size-5.5" />
      <div className={cx("min-w-32 flex-1 wrap-anywhere", off && "text-muted")}>
        <AgentLink agent={agent} onOpen={onOpen}>
          {agent.name}
        </AgentLink>
        {!missing && (
          <p className="text-small text-muted">
            {agent.version}
            {optionalUpdate(agent) && <UpdateMark />}
            <ShownModels agent={agent} counted={counted} after={agent.version ? " · " : ""} />
          </p>
        )}
        {said && <p className="text-small text-muted">{said}</p>}
      </div>
      {!missing && (
        <span
          className={cx(
            "shrink-0 text-small",
            !off && agent.state === "ready" && !agent.signInUnknown
              ? "text-done"
              : !off && agent.state === "outdated"
                ? "text-appr-badge-fg"
                : "text-muted",
          )}
        >
          {off ? "Turned off" : stateWords(agent)}
        </span>
      )}
      <div className="relative flex shrink-0 items-center gap-2 empty:hidden">{actions}</div>
      {!missing && <ChevronRight aria-hidden className="size-4 shrink-0 text-muted" />}
      {note}
    </div>
  );
}

function AgentCard({
  agent,
  onOpen,
  actions,
  note,
}: {
  agent: Agent;
  onOpen: () => void;
  actions: ReactNode;
  note: ReactNode;
}) {
  return (
    <li className="relative flex flex-col items-center gap-2 rounded-card bg-fill px-3 py-4 text-center transition-colors hover:bg-hover">
      <AgentMark agent={agent.id} size="size-6" />
      <AgentLink agent={agent} onOpen={onOpen}>
        {agent.name}
      </AgentLink>
      <div className="relative empty:hidden">{actions}</div>
      {note}
    </li>
  );
}

function AgentHeader({
  agent,
  copy,
  preferences,
  setups,
  select,
  actions,
}: {
  agent: Agent;
  copy: AgentCopy | undefined;
  preferences: Parameters<typeof AgentDetail>[0]["preferences"];
  setups: Setups;
  select: (selection: Selection) => void;
  actions: ReactNode;
}) {
  const isDefault = copy ? isDefaultOn(copy, agent.id) : false;
  const removed = isRemoved(copy?.settings, agent.id);
  const off = isOff(preferences.value?.agentPreferences, agent.id);
  const locked = preferences.disabled || preferences.value === undefined;
  const providers = useProviderCount(agent);
  const said = explanation(agent);
  const again =
    setups.status !== "unsupported" &&
    agent.state === "ready" &&
    !agent.signInUnknown &&
    offers(agent).signIn &&
    !setups.active().some((item) => item.summary.agent === agent.id);
  const turn = (to: "on" | "off") =>
    void preferences.write(turned(preferences.value, agent.id, to));
  return (
    <header className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <AgentMark agent={agent.id} size="size-7" />
        <div className="min-w-0 flex-1 basis-40 wrap-anywhere">
          <h3 className="text-title">{agent.name}</h3>
          {agent.usualName !== undefined && (
            <p className="text-small text-muted">{agent.usualName}</p>
          )}
          <p className="text-small text-muted">
            {[
              versionPair(agent),
              stateWords(agent),
              removed ? "Removed" : off && "Turned off",
              providers > 1 && `${providers} providers`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        {optionalUpdate(agent) && <span className="text-small text-accent">Update available</span>}
        {actions}
        {off && !removed && (
          <Button disabled={locked} onClick={() => turn("on")}>
            Turn on
          </Button>
        )}
        <Menu
          align="end"
          wide={isDefault && !off}
          trigger={<IconButton label={`Actions for ${agent.name}`} icon={<Ellipsis />} />}
        >
          {again && (
            <MenuItem
              disabled={!!setups.reason(agent.id, "signIn")}
              onClick={() => select({ agent, action: "signIn" })}
            >
              Sign in again
            </MenuItem>
          )}
          <MenuItem
            onClick={() => {
              checkAgent(setups, agent);
            }}
          >
            Check again
          </MenuItem>
          {!off && (
            <MenuItem
              disabled={locked || isDefault}
              detail={isDefault ? startsWithIt : undefined}
              onClick={() => turn("off")}
            >
              Turn off
            </MenuItem>
          )}
        </Menu>
      </div>
      {said && <p className="text-small text-muted">{said}</p>}
      {removed && copy && <RemovedNotice copies={[copy]} />}
      {off && !removed && (
        <p className="text-small text-muted">
          It is left out of the agent pickers and automations on this connection. Its sessions stay
          readable.
        </p>
      )}
    </header>
  );
}
