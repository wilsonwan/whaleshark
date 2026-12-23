import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ConnectionNotice, directorySummary, toneDot } from "../connection";
import { localMachine } from "../desktop/server";
import { inSentence, useMachineName } from "../machines/name";
import { listAgents, useAgentList, useListAgentsWhenShown } from "../new-session/agents";
import {
  SourceProvider,
  useConnection,
  useSource,
  useSourceState,
  type Agent,
  type SessionSource,
} from "../sessions";
import { useScope } from "../settings/scope";
import { SettingsGroup, SettingsPageBody } from "../settings/SettingsGroup";
import { AgentMark } from "../agent-line/AgentMark";
import { ArrowLeft, ChevronRight, Ellipsis, RefreshCw } from "lucide-react";
import { agentPreferences } from "../settings/machine-settings";
import { useSetting } from "../settings/setting";
import { AgentDetail, ShownModels, useProviderCount } from "./AgentDetail";
import { openAgentSettings, leaveAgent, showAgentsOf, useAgentsPlace, wayBack } from "./open";
import { isOff, withPreference } from "./preferences";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem } from "../ui/Menu";
import { Tabs } from "../ui/Tabs";
import { SetupDialog, type Selection } from "./SetupDialog";
import { Setups } from "./runs";
import { offers, states, titleFor, type Action } from "./setup";

const stores = new WeakMap<SessionSource, Setups>();

/** The agents of one connection at a time. `inUse` is the connection the person works on. */
export function AgentsPage({ inUse }: { inUse?: string }) {
  const source = useSource();
  const { machines, several, chosen } = useScope();
  const place = useAgentsPlace();
  const has = (id: string | null | undefined) => machines.some((machine) => machine.id === id);
  const shown = [place.machine, chosen, inUse].find(has) ?? machines[0]?.id;
  const target = (shown && source.forMachine?.(shown)) || source;
  const summary = machines.map(directorySummary);
  const away = machines.some(
    (machine, i) => machine.id === shown && summary[i]!.tone !== "connected",
  );
  const page = <Agents agent={place.agent} focus={place.focus} counted />;
  const tabs = () => (
    <Tabs
      aria-label="Connections"
      segmented
      value={shown}
      onValueChange={showAgentsOf}
      bar={{ drags: false, end: away ? null : <CheckAgain source={target} /> }}
      tabs={machines.map((machine, i) => {
        const { text, tone } = summary[i]!;
        return {
          value: machine.id,
          label: machine.name,
          name: `${machine.name}, ${text}`,
          title: machine.name,
          icon: (
            <span aria-hidden className={cx("size-1.75 shrink-0 rounded-full", toneDot[tone])} />
          ),
          panel: machine.id === shown ? page : undefined,
        };
      })}
    />
  );
  return (
    <SourceProvider key={target.routeKey ?? ""} source={target}>
      <Listing />
      {!several || place.agent !== null ? page : tabs()}
    </SourceProvider>
  );
}

function CheckAgain({ source }: { source: SessionSource }) {
  return (
    <IconButton
      label="Check again"
      icon={<RefreshCw />}
      onClick={() => listAgents(source, true, true)}
    />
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
  let setups = stores.get(source);
  if (!setups || setups.machine !== machine) {
    setups = new Setups(source, machine);
    stores.set(source, setups);
  }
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
  const preferences = useSetting(agentPreferences, true);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus === null || document.activeElement !== document.body) return;
    root.current?.querySelector<HTMLElement>(`[data-agent-focus="${CSS.escape(focus)}"]`)?.focus();
  }, [focus]);

  const agents = list.status === "listed" ? list.agents : [];
  const open = (agent: Agent) => openAgentSettings(agent.id, source.machineId);
  const row = (agent: Agent) => (
    <AgentRow
      key={agent.id}
      agent={agent}
      off={isOff(preferences.value, agent.id)}
      counted={counted}
      onOpen={() => open(agent)}
      actions={<SetupActions agent={agent} setups={setups} select={select} />}
    />
  );
  function content() {
    if (setups.status === "offline")
      return (
        <div className="flex flex-col gap-3">
          <p>{connecting ? `Connecting to ${name}…` : `Connect to ${name} to see its agents.`}</p>
          <div className="-mx-2">
            <ConnectionNotice hasData={false} />
          </div>
        </div>
      );
    if (list.status === "loading") return <p role="status">Loading agents…</p>;
    if (list.status === "failed")
      return (
        <div role="alert">
          {list.message} <Button onClick={reload}>Try again</Button>
        </div>
      );
    if (page !== null) {
      const agent = agents.find((entry) => entry.id === page);
      if (!agent) return <p>{name} does not list this agent.</p>;
      return (
        <div className="flex flex-col gap-6">
          <AgentHeader
            agent={agent}
            preferences={preferences}
            setups={setups}
            select={select}
            actions={<SetupActions agent={agent} setups={setups} select={select} />}
          />
          <AgentDetail agent={agent} preferences={preferences} />
        </div>
      );
    }
    const missing = agents.filter((agent) => agent.state === "missing");
    const installed = agents.filter((agent) => agent.state !== "missing");
    if (installed.length === 0 && missing.length > 0)
      return (
        <section aria-label={`No agents on ${name} yet`} className="flex flex-col gap-5 pt-3">
          <div className="text-center">
            <h3 className="text-title">No agents on {name} yet</h3>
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
                actions={<SetupActions agent={agent} setups={setups} select={select} card />}
              />
            ))}
          </ul>
        </section>
      );
    return (
      <SettingsPageBody>
        <SettingsGroup label={`Installed on ${name}`}>{installed.map(row)}</SettingsGroup>
        {missing.length > 0 && (
          <SettingsGroup title="Not installed">{missing.map(row)}</SettingsGroup>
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
          Agents on {name}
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
      className="min-w-0 text-left outline-none after:absolute after:inset-0 after:rounded-row hover:after:bg-hover focus-visible:after:outline-2 focus-visible:after:outline-accent"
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
}: {
  agent: Agent;
  off: boolean;
  counted: boolean;
  onOpen: () => void;
  actions: ReactNode;
}) {
  const missing = agent.state === "missing";
  return (
    <div
      role="group"
      aria-label={agent.name}
      className="relative flex min-h-13 items-center gap-3 px-3.5 py-2"
    >
      <AgentMark agent={agent.id} size="size-5.5" />
      <div className={cx("min-w-0 flex-1 wrap-anywhere", off && "text-muted")}>
        <AgentLink agent={agent} onOpen={onOpen}>
          {agent.name}
        </AgentLink>
        {!missing && (
          <p className="text-small text-muted">
            {agent.version}
            <ShownModels agent={agent} counted={counted} after={agent.version ? " · " : ""} />
          </p>
        )}
        {!missing && agent.message && <p className="text-small text-muted">{agent.message}</p>}
      </div>
      {!missing && (
        <span className="shrink-0 text-small text-muted">
          {off ? "Turned off" : states[agent.state]}
        </span>
      )}
      <div className="relative flex shrink-0 items-center gap-2 empty:hidden">{actions}</div>
      {!missing && <ChevronRight aria-hidden className="size-4 shrink-0 text-muted" />}
    </div>
  );
}

function AgentCard({
  agent,
  onOpen,
  actions,
}: {
  agent: Agent;
  onOpen: () => void;
  actions: ReactNode;
}) {
  return (
    <li className="relative flex flex-col items-center gap-2 rounded-card bg-fill px-3 py-4 text-center">
      <AgentMark agent={agent.id} size="size-6" />
      <AgentLink agent={agent} onOpen={onOpen}>
        {agent.name}
      </AgentLink>
      <div className="relative empty:hidden">{actions}</div>
    </li>
  );
}

/** What can be done to get the agent ready: at most one blue button, or the run under way. */
function SetupActions({
  agent,
  setups,
  select,
  card = false,
}: {
  agent: Agent;
  setups: Setups;
  select: (selection: Selection) => void;
  card?: boolean;
}) {
  const check = agent.state === "unknown" && (
    <Button onClick={() => listAgents(setups.source, true, true)}>Check again</Button>
  );
  if (setups.status === "unsupported") return check;
  const run = setups.active().find((item) => item.summary.agent === agent.id);
  if (run) {
    const { action } = run.summary;
    const label = action === "install" ? "Installing…" : "Signing in…";
    return <Button onClick={() => select({ agent, action, run })}>{label}</Button>;
  }
  const { install, signIn } = offers(agent);
  function start(action: Action, label: string, needed: boolean) {
    const reason = setups.reason(agent.id, action);
    return (
      <div className="flex items-center" title={reason ?? undefined}>
        <Button
          variant={needed ? "primary" : "default"}
          className={cx(card && "bg-transparent! text-accent!")}
          disabled={!!reason}
          onClick={() => select({ agent, action })}
          aria-label={titleFor(agent, action)}
        >
          {label}
        </Button>
      </div>
    );
  }
  return (
    <>
      {check}
      {install &&
        (install.command ? (
          start(
            "install",
            agent.state === "outdated" ? "Update" : "Install",
            agent.state === "outdated",
          )
        ) : (
          <a className="text-small underline" href={install.docs} target="_blank" rel="noreferrer">
            How to install {agent.name}
          </a>
        ))}
      {signIn &&
        agent.state !== "ready" &&
        start("signIn", "Sign in", agent.state === "signed-out")}
    </>
  );
}

function AgentHeader({
  agent,
  preferences,
  setups,
  select,
  actions,
}: {
  agent: Agent;
  preferences: Parameters<typeof AgentDetail>[0]["preferences"];
  setups: Setups;
  select: (selection: Selection) => void;
  actions: ReactNode;
}) {
  const isDefault = useSourceState()?.settings?.newSessionAgent?.agent === agent.id;
  const off = isOff(preferences.value, agent.id);
  const locked = preferences.disabled || preferences.value === undefined;
  const providers = useProviderCount(agent);
  const again =
    setups.status !== "unsupported" &&
    agent.state === "ready" &&
    offers(agent).signIn &&
    !setups.active().some((item) => item.summary.agent === agent.id);
  const turn = (on: boolean) =>
    void preferences.write(
      withPreference(preferences.value, agent.id, (current) => ({
        ...current,
        off: !on || undefined,
      })),
    );
  return (
    <header className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <AgentMark agent={agent.id} size="size-7" />
        <div className="min-w-0 flex-1 basis-40 wrap-anywhere">
          <h3 className="text-title">{agent.name}</h3>
          <p className="text-small text-muted">
            {[
              agent.version,
              states[agent.state],
              off && "Turned off",
              providers > 1 && `${providers} providers`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        {actions}
        {off && (
          <Button disabled={locked} onClick={() => turn(true)}>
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
          <MenuItem onClick={() => listAgents(setups.source, true, true)}>Check again</MenuItem>
          {!off && (
            <MenuItem
              disabled={locked || isDefault}
              detail={
                isDefault
                  ? "New sessions start with it. Choose another in Sessions first."
                  : undefined
              }
              onClick={() => turn(false)}
            >
              Turn off
            </MenuItem>
          )}
        </Menu>
      </div>
      {agent.message && <p className="text-small text-muted">{agent.message}</p>}
      {off && (
        <p className="text-small text-muted">
          It is left out of the agent pickers and automations on this connection. Its sessions stay
          readable.
        </p>
      )}
    </header>
  );
}
