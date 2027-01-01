import { CustomActions } from "./AddAgent";
import { agentUpdatesFeature, agentUpdateChecksFeature } from "@whaleshark/protocol";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction,
} from "react";
import { AgentMark } from "../agent-line";
import { ConnectionNotice } from "../connection";
import { listAgents, useAgentList, useListAgentsWhenShown, type AgentList } from "../new-session";
import {
  hasFeature,
  ready,
  SourceProvider,
  useSource,
  type Agent,
  type SessionSource,
} from "../sessions";
import {
  putSetting,
  checkAgentUpdates,
  updateAgents,
  useEveryTarget,
  useSetting,
  useTargetSetting,
  type SettingsTarget,
} from "../settings";
import { Button } from "../ui/Button";
import { Switch } from "../ui/Switch";
import { AgentDetail } from "./AgentDetail";
import { AgentModels } from "./AgentModels";
import { isRemoved, turned } from "./details";
import { installWords, InstallNote } from "./InstallNote";
import { LookRows } from "./LookRows";
import { leaveAgent, openAgentSettings, useAgentsPlace, wayBack } from "./open";
import {
  agentChoices,
  agentPreferences,
  agentSetup,
  isOff,
  withSetup,
  type AgentSetup,
} from "./preferences";
import {
  isDefaultOn,
  isRemovedFrom,
  RemoveAgent,
  RemovedAgents,
  RemovedNotice,
  shownAgent,
} from "./Removal";
import { checkAgents, ReleaseStatus, UpdateMark } from "./ReleaseStatus";
import { offers, stateWords, unattended, optionalUpdate, versionPair } from "./setup";
import { checkAgent, SetupActions } from "./SetupActions";
import { SetupDialog, type Selection } from "./SetupDialog";
import { setupsOf } from "./setups";
import { availableUpdates } from "./UpdateAll";

type Listings = Map<SessionSource, AgentList>;
type Computer = SettingsTarget & { agents: readonly Agent[]; setups: ReturnType<typeof setupsOf> };
type Copy = Computer & { agent: Agent };

function Listing({ publish }: { publish: Dispatch<SetStateAction<Listings>> }) {
  const source = useSource();
  useListAgentsWhenShown(source, "agents");
  const { list } = useAgentList(source);
  const setups = setupsOf(source, source.machineId!);
  const revision = useSyncExternalStore(setups.subscribe, setups.snapshot);
  useLayoutEffect(() => {
    publish((previous) => new Map(previous).set(source, list));
  }, [publish, source, list, revision]);
  useLayoutEffect(
    () => () =>
      publish((previous) => {
        const next = new Map(previous);
        next.delete(source);
        return next;
      }),
    [publish, source],
  );
  return null;
}

/** The state of an agent on each computer. */
function summary(copies: Copy[]) {
  const groups = new Map<string, string[]>();
  for (const { agent, name, settings } of copies) {
    const state =
      agent.state === "missing"
        ? stateWords(agent)
        : isRemoved(settings, agent.id)
          ? "Removed"
          : isOff(settings?.agentPreferences, agent.id)
            ? "Turned off"
            : agent.state === "outdated"
              ? "Update"
              : stateWords(agent);
    groups.set(state, [...(groups.get(state) ?? []), name]);
  }
  if (groups.size === 1 && groups.has("Ready"))
    return copies.length === 1
      ? "Ready on " + copies[0]!.name
      : "Ready on " + copies.length + " computers";
  groups.delete("Ready");
  return Array.from(
    groups,
    ([state, names]) => state + " on " + (names.length === 1 ? names[0] : names.length),
  ).join(" · ");
}

const pendingAutomatic = new WeakMap<SessionSource, () => void>();
const pendingChecks = new WeakMap<SessionSource, () => void>();

function whenConnected(target: SettingsTarget, value: boolean, checks: boolean) {
  const pending = checks ? pendingChecks : pendingAutomatic;
  const setting = checks ? checkAgentUpdates : updateAgents;
  const { source, machine } = target;
  pending.get(source)?.();
  const stop = source.subscribe((change) => {
    const current = source.forMachine?.(machine!) ?? source;
    const connection = current.getConnection();
    const retired = change.retired?.includes(machine!);
    if (!retired && !ready(connection)) return;
    stop();
    pending.delete(source);
    if (!retired && hasFeature(connection, checks ? agentUpdateChecksFeature : agentUpdatesFeature))
      void putSetting(
        { ...target, source: current, connection, settings: current.getState()?.settings ?? null },
        setting,
        () => current.updateSettings(setting.change(value)),
      );
  });
  pending.set(source, stop);
}

export function Automatic({
  computers,
  away,
}: {
  computers: SettingsTarget[];
  away: SettingsTarget[];
}) {
  const checking = computers.filter(
    (c) =>
      hasFeature(c.connection, agentUpdateChecksFeature) &&
      c.settings?.checkAgentUpdates !== undefined,
  );
  const checks = useTargetSetting(checkAgentUpdates, [...checking, ...away]);
  const enabled = checking.filter((c) => c.settings?.checkAgentUpdates).length;
  const supported = computers.filter(
    (c) => hasFeature(c.connection, agentUpdatesFeature) && c.settings?.updateAgents !== undefined,
  );
  const automatic = useTargetSetting(updateAgents, [...supported, ...away]);
  const on = supported.filter((c) => c.settings?.updateAgents).length;

  return (
    <>
      {checking.length > 0 && (
        <>
          <label className="flex items-center justify-between gap-4">
            <span>
              Check for agent updates
              {checks.mixed && (
                <span className="block text-small text-muted">
                  On for {enabled} of {checking.length}
                </span>
              )}
            </span>
            <Switch
              mixed={checks.mixed}
              checked={enabled === checking.length}
              disabled={checks.disabled}
              onCheckedChange={(value) => {
                for (const c of away) whenConnected(c, value, true);
                void checks.write(value);
              }}
            />
          </label>
          <p className="text-small text-muted">
            Turning checks off can delay new models and pauses automatic updates.
          </p>
          {checks.failure && <p role="alert">{checks.failure}</p>}
          {computers
            .filter((c) => !checking.includes(c))
            .map((c) => (
              <p key={c.machine}>Update the server on {c.name} to check for agent updates.</p>
            ))}
          {checking.map((c) => (
            <ReleaseStatus
              key={c.machine}
              source={c.source}
              name={computers.length > 1 ? c.name : undefined}
              enabled={!!c.settings?.checkAgentUpdates}
              button={computers.length === 1}
            />
          ))}
        </>
      )}
      {!!supported.length && (
        <label className="flex items-center justify-between gap-4">
          <span>
            Update agents by itself while nothing is running
            {automatic.mixed && (
              <span className="block text-small text-muted">
                On for {on} of {supported.length}
              </span>
            )}
          </span>
          <Switch
            mixed={automatic.mixed}
            checked={on === supported.length}
            disabled={automatic.disabled}
            onCheckedChange={(value) => {
              for (const c of away) whenConnected(c, value, false);

              void automatic.write(value);
            }}
          />
        </label>
      )}
      {automatic.failure && <p role="alert">{automatic.failure}</p>}
      {computers
        .filter((c) => !supported.includes(c) && (computers.length > 1 || away.length > 0))
        .map((c) => (
          <p key={c.machine}>{c.name} was left out of automatic updates.</p>
        ))}
      {away
        .filter((c) => pendingChecks.has(c.source) || pendingAutomatic.has(c.source))
        .map((c) => (
          <p key={c.machine}>{c.name} will get the change when connected while the app is open.</p>
        ))}
    </>
  );
}

export function OfflineComputers({ away }: { away: SettingsTarget[] }) {
  return (
    <>
      {away.map((c) => (
        <SourceProvider key={c.machine} source={c.source}>
          <p>Connect to {c.name} to see its agents.</p>
          <ConnectionNotice hasData={false} />
        </SourceProvider>
      ))}
    </>
  );
}

export function ComputerAgents() {
  const targets = useEveryTarget();
  const { agent: page, focus } = useAgentsPlace();
  const [lists, publish] = useState<Listings>(new Map());
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus !== null && document.activeElement === document.body)
      root.current
        ?.querySelector<HTMLElement>(`[data-agent-focus="${CSS.escape(focus)}"]`)
        ?.focus();
  }, [focus, lists]);
  const computers = targets
    .filter((t) => ready(t.connection))
    .map((t) => {
      const list = lists.get(t.source);
      return {
        ...t,
        agents: list?.status === "listed" ? list.agents : [],
        setups: setupsOf(t.source, t.machine!),
      };
    });
  const away = targets.filter((t) => !ready(t.connection));
  const rows = new Map<string, Copy[]>();
  const updates = computers.map((c) => ({
    c,
    agents: hasFeature(c.connection, agentUpdatesFeature)
      ? availableUpdates(c.setups, c.agents, c.settings)
      : [],
  }));
  for (const c of computers)
    for (const agent of c.agents) {
      const row = rows.get(agent.id) ?? [];
      row.push({ ...c, agent });
      rows.set(agent.id, row);
    }
  const copies = page ? rows.get(page) : undefined;
  const groups = [...rows.values()];
  const removed = groups.filter(isRemovedFrom);
  const names = groups.map(shownAgent);
  return (
    <div ref={root} className="flex flex-col gap-4 wrap-anywhere">
      {computers.map((c) => (
        <SourceProvider key={c.machine} source={c.source}>
          <Listing publish={publish} />
        </SourceProvider>
      ))}
      {page && (
        <Button className="self-start" data-agent-focus={wayBack} onClick={leaveAgent}>
          Back to agents
        </Button>
      )}
      <OfflineComputers away={away} />
      {computers.map((c) => {
        const list = lists.get(c.source);
        return (
          <div key={c.machine} className="empty:hidden">
            {(!list || list.status === "loading") && (
              <p role="status">Loading agents on {c.name}…</p>
            )}
            {list?.status === "failed" && (
              <p role="alert">
                {c.name}: {list.message}{" "}
                <Button onClick={() => listAgents(c.source)}>Try again on {c.name}</Button>
              </p>
            )}
            {c.setups.error && (
              <p role="alert">
                {c.name}: {c.setups.error}{" "}
                <Button onClick={c.setups.refresh}>Try again on {c.name}</Button>
              </p>
            )}
            {page &&
              list?.status === "listed" &&
              !copies?.some((row) => row.source === c.source) && (
                <p>{c.name} does not list this agent.</p>
              )}
          </div>
        );
      })}
      {page ? (
        copies && <Detail key={page} copies={copies} agents={names} computers={computers} />
      ) : (
        <>
          <Automatic computers={computers} away={away} />
          <div className="flex gap-2">
            {updates.some((u) => u.agents.length) && (
              <Button
                onClick={() => {
                  for (const { c, agents } of updates)
                    if (agents.length) void c.setups.updateAll(agents);
                }}
              >
                Update all
              </Button>
            )}
            {(computers.length !== 1 ||
              !hasFeature(computers[0]!.connection, agentUpdateChecksFeature)) && (
              <Button
                onClick={() => {
                  for (const { source, agents } of computers) void checkAgents(source, agents);
                }}
              >
                Check again
              </Button>
            )}
          </div>
          {Array.from(rows, ([id, group]) =>
            removed.includes(group) ? null : (
              <div key={id}>
                <button
                  type="button"
                  className="flex w-full items-center gap-3 rounded-row p-3 text-left hover:bg-hover"
                  data-agent-focus={id}
                  onClick={() => openAgentSettings(id, undefined)}
                >
                  <AgentMark agent={id} />
                  <span className="min-w-0 flex-1">
                    {shownAgent(group).name}{" "}
                    <span className="block truncate text-small text-muted">{summary(group)}</span>
                    {group
                      .filter((c) => optionalUpdate(c.agent))
                      .map((c) => (
                        <span key={c.machine} className="block text-small text-muted">
                          {c.name} · {c.agent.version} <UpdateMark />
                        </span>
                      ))}
                  </span>
                </button>
                {group.map((c) => {
                  const words =
                    installWords(c.setups, c.agent, c.agents) ??
                    (c.setups.installFailure(id)
                      ? (c.setups.installFailure(id)?.reason ?? "Install failed")
                      : undefined);
                  return (
                    words && (
                      <p role="status" key={c.machine}>
                        {c.name} · {words}
                      </p>
                    )
                  );
                })}
              </div>
            ),
          )}
          <RemovedAgents rows={removed} list={root} combined />
        </>
      )}
    </div>
  );
}

export function ownsModels(c: SettingsTarget) {
  return c.settings?.onlyHere?.some((id) => id === "agentPreferences" || id === "onlyModels");
}

function Detail({
  copies,
  agents,
  computers,
}: {
  copies: Copy[];
  agents: readonly Agent[];
  computers: readonly Computer[];
}) {
  const { machine } = useAgentsPlace();
  const shared = copies.filter((c) => !ownsModels(c));
  const preferences = useTargetSetting(agentPreferences, shared);
  const host =
    copies.find((c) => c.agent.capabilities.models && c.agent.state === "ready") ??
    copies.find((c) => c.agent.capabilities.models) ??
    copies[0]!;
  const { agent } = host;
  const { name: shownName, usualName } = shownAgent(copies);
  const value = agentChoices(preferences.targets[0]?.settings);
  const setup = agentSetup(value, agent.id);
  const kept = shared.filter((c) => !isRemoved(c.settings, agent.id));
  const power = useTargetSetting(agentPreferences, kept);
  const enabled = power.targets.filter(
    (t) => !agentSetup(agentChoices(t.settings), agent.id).off,
  ).length;
  const allOn = enabled === power.targets.length;
  const removedAt = copies.filter((c) => isRemoved(c.settings, agent.id));
  const [chosen, choose] = useState<SettingsTarget[] | null>(null);
  const selected = (c: Copy) =>
    chosen?.some((t) => t.source === c.source && t.connection === c.connection);
  const missing = copies.filter(
    (c) =>
      c.agent.state === "missing" &&
      offers(c.agent).install?.command &&
      !c.setups.reason(agent.id, "install", unattended(c.agent)),
  );
  function change(edit: (setup: AgentSetup) => AgentSetup) {
    return preferences.write(withSetup(value, agent.id, edit), (target) =>
      withSetup(agentChoices(target.settings), agent.id, edit),
    );
  }
  return (
    <>
      <div>
        <h3 className="text-title">
          {usualName !== undefined
            ? shownName
            : (copies.find((c) => c.machine === machine)?.agent.name ?? agent.name)}
        </h3>
        {usualName !== undefined && <p className="text-small text-muted">{usualName}</p>}
      </div>
      {isRemovedFrom(copies) && <RemovedNotice copies={removedAt} combined />}
      {value && kept.length > 0 && !isRemovedFrom(copies) && (
        <Switch
          label="Turned on"
          checked={allOn}
          mixed={enabled > 0 && !allOn}
          disabled={power.disabled || (allOn && kept.some((c) => isDefaultOn(c, agent.id)))}
          onCheckedChange={(on) =>
            void power.write({ agentPreferences: {} }, (target) =>
              turned(agentChoices(target.settings), agent.id, on ? "on" : "off"),
            )
          }
        />
      )}
      {preferences.failure && <p role="alert">{preferences.failure}</p>}
      <LookRows agent={agent} agents={agents} targets={computers} />
      {agent.capabilities.models && (
        <SourceProvider source={host.source}>
          <AgentModels
            agent={agent}
            setup={setup}
            locked={preferences.disabled}
            change={change}
            computers={copies}
          />
        </SourceProvider>
      )}
      <details className="text-small text-muted">
        <summary>How this works</summary>
        Settings apply to computers that share them. Sign in separately on each computer.
      </details>
      {chosen ? (
        <fieldset className="flex flex-col gap-2">
          <legend>Install {agent.name} on</legend>
          {missing.map((c) => (
            <label key={c.machine}>
              <input
                type="checkbox"
                checked={selected(c) ?? false}
                onChange={(e) =>
                  choose(
                    e.target.checked ? [...chosen, c] : chosen.filter((s) => s.source !== c.source),
                  )
                }
              />{" "}
              {c.name}
            </label>
          ))}
          <Button
            disabled={!missing.some(selected)}
            onClick={() => {
              for (const c of missing)
                if (selected(c))
                  void c.setups.start({ agent: agent.id, action: "install" }, unattended(c.agent));
              choose(null);
            }}
          >
            Install selected
          </Button>
          <Button onClick={() => choose(null)}>Cancel</Button>
        </fieldset>
      ) : (
        missing.length > 0 && <Button onClick={() => choose(missing)}>Install</Button>
      )}
      {copies.map((c) => (
        <SourceProvider key={c.machine} source={c.source}>
          <Computer copy={c} />
        </SourceProvider>
      ))}
    </>
  );
}

function Computer({ copy: c }: { copy: Copy }) {
  const { agent, agents, setups, name, source } = c;
  const preferences = useSetting(agentPreferences, true);
  const [selection, select] = useState<Selection | null>(null);
  const on = " on " + name;
  const own = ownsModels(c);
  const removed = isRemoved(c.settings, agent.id);
  const off = isOff(c.settings?.agentPreferences, agent.id);
  const words = [
    removed ? "Removed" : off && "Turned off",
    stateWords(agent),
    versionPair(agent),
    agent.message,
  ];
  return (
    <section aria-label={name} className="flex flex-col gap-2 border-t border-line pt-3">
      <h4 className="font-semibold">{name}</h4>
      <p>{words.filter(Boolean).join(" · ")}</p>
      <div className="flex flex-wrap gap-2">
        {optionalUpdate(agent) && (
          <span className="self-center text-small text-accent">Update available</span>
        )}
        <SetupActions {...{ agent, agents, setups, select, on }} />
        {agent.state === "ready" &&
          !agent.signInUnknown &&
          offers(agent).signIn &&
          setups.status !== "unsupported" && (
            <Button
              disabled={!!setups.reason(agent.id, "signIn")}
              onClick={() => select({ agent, action: "signIn" })}
            >
              Sign in again{on}
            </Button>
          )}
        {agent.state !== "unknown" && (
          <Button onClick={() => checkAgent(setups, agent)}>Check again{on}</Button>
        )}
      </div>
      <InstallNote agent={agent} setups={setups} computer={name} />
      <CustomActions agent={agent} setups={setups} select={select} />
      {removed && <RemovedNotice copies={[c]} on={on} />}
      <RemoveAgent copy={c} on={on} />
      {own && !removed && (
        <Switch
          label={"Turned on · " + name}
          checked={!agentSetup(preferences.value, agent.id).off}
          disabled={
            preferences.disabled ||
            (isDefaultOn(c, agent.id) && !agentSetup(preferences.value, agent.id).off)
          }
          onCheckedChange={(value) =>
            void preferences.write(turned(preferences.value, agent.id, value ? "on" : "off"))
          }
        />
      )}
      <AgentDetail agent={agent} preferences={preferences} computer={name} showModels={!!own} />
      {selection && (
        <SetupDialog
          key={selection.run?.summary.id ?? selection.action}
          setups={setups}
          selection={selection}
          machine={name}
          onComputer={on}
          select={select}
          list={{ status: "listed", agents }}
          reload={() => listAgents(source, true, true)}
        />
      )}
    </section>
  );
}
