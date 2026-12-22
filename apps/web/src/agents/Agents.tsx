import { useId, useState, useSyncExternalStore } from "react";
import { localMachine } from "../desktop/server";
import { inSentence, useMachineName } from "../machines/name";
import { useAgentList, useListAgentsWhenShown } from "../new-session/agents";
import {
  SourceProvider,
  useConnection,
  useSource,
  type Agent,
  type SessionSource,
} from "../sessions/data";
import { MachineCaption } from "../settings/MachineCaption";
import { useScope } from "../settings/scope";
import { SettingsGroup, SettingsPageBody } from "../settings/SettingsGroup";
import { AgentMark } from "../agent-line/AgentMark";
import { ChevronRight, Ellipsis } from "lucide-react";
import { Badge } from "../ui/Badge";
import { agentPreferences } from "../settings/machine-settings";
import { TitleWriterSetting } from "../settings/TitleWriter";
import { NewSessionAgentSetting } from "../settings/NewSessionAgent";
import { useSetting } from "../settings/setting";
import { settingNameMark } from "../settings/reveal";
import { useOverlays } from "../shell/overlays";
import { AgentDetail } from "./AgentDetail";
import { agentOfSetting, agentSettingName } from "./open";
import { isOff } from "./preferences";
import { Button } from "../ui/Button";
import { Menu, MenuItem } from "../ui/Menu";
import { SetupDialog, type Selection } from "./SetupDialog";
import { Setups } from "./runs";
import { offers, states, titleFor, type Action } from "./setup";

const stores = new WeakMap<SessionSource, Setups>();

function ConnectionAgents() {
  useListAgentsWhenShown(useSource(), "agents");
  return <Agents />;
}

export function AgentsPage() {
  const source = useSource();
  const { machines, all } = useScope();
  const { forMachine } = source;
  const shown = forMachine && all ? machines.map((machine) => forMachine(machine.id)) : [source];
  return (
    <SettingsPageBody>
      <MachineCaption leftOut={false} />
      <SettingsGroup title="Default for new sessions">
        <NewSessionAgentSetting />
        <TitleWriterSetting />
      </SettingsGroup>
      {shown.map((each) => (
        <SourceProvider key={each.routeKey ?? ""} source={each}>
          <ConnectionAgents />
        </SourceProvider>
      ))}
    </SettingsPageBody>
  );
}

export function Agents() {
  const source = useSource();
  const connection = useConnection();
  const server = connection.source === "server" ? connection : null;
  const name = useMachineName(server?.state.machine ?? localMachine);
  if (server?.state.state === "no-machine") return <p>Choose a connection to see its agents.</p>;
  const machine = server?.state.machine ?? "";
  let setups = stores.get(source);
  if (!setups || setups.machine !== machine) {
    setups = new Setups(source, machine);
    stores.set(source, setups);
  }
  return <AgentList key={machine} setups={setups} name={name ?? machine} />;
}

function AgentList({ setups, name }: { setups: Setups; name: string }) {
  useSyncExternalStore(setups.subscribe, setups.snapshot, setups.snapshot);
  const { list, reload } = useAgentList(setups.source);
  const [selection, select] = useState<Selection | null>(null);
  const asked = useOverlays().setting;
  const [opened, setOpened] = useState<string | null>(() => agentOfSetting(asked?.name));
  const [answered, setAnswered] = useState(asked);
  if (asked !== answered) {
    setAnswered(asked);
    const wanted = agentOfSetting(asked?.name);
    if (wanted) setOpened(wanted);
  }
  const preferences = useSetting(agentPreferences, true);
  const detailIds = useId();
  const active = setups.active();
  function actions(agent: Agent) {
    const check = agent.state === "unknown" && <Button onClick={reload}>Check again</Button>;
    if (setups.status === "unsupported") return check;
    const run = active.find((item) => item.summary.agent === agent.id);
    if (run) {
      const { action } = run.summary;
      const label = action === "install" ? "Installing…" : "Signing in…";
      return <Button onClick={() => select({ agent, action, run })}>{label}</Button>;
    }
    const { install, signIn } = offers(agent);
    function start(action: Action) {
      const reason = setups.reason(agent.id, action);
      const open = () => select({ agent, action });
      const title = titleFor(agent, action);
      return (
        <div className="row-action flex items-center" title={reason ?? undefined}>
          {agent.state === "ready" ? (
            <Menu
              align="end"
              trigger={
                <Button className="row-action" aria-label={`Actions for ${agent.name}`}>
                  <Ellipsis className="size-4" />
                </Button>
              }
            >
              <MenuItem disabled={!!reason} onClick={open}>
                Sign in again
              </MenuItem>
            </Menu>
          ) : (
            <Button disabled={!!reason} onClick={open} aria-label={title}>
              {action === "signIn" ? "Sign in" : agent.state === "outdated" ? "Update" : "Install"}
            </Button>
          )}
        </div>
      );
    }
    return (
      <>
        {check}
        {install &&
          (install.command ? (
            start("install")
          ) : (
            <a
              className="text-small underline"
              href={install.docs}
              target="_blank"
              rel="noreferrer"
            >
              How to install {agent.name}
            </a>
          ))}
        {signIn && start("signIn")}
      </>
    );
  }
  const agents = list.status === "listed" ? list.agents : [];
  const offline = setups.status === "offline";
  return (
    <>
      {!offline && setups.error && !selection && (
        <div role="alert" className="flex items-center gap-2 text-small text-error wrap-anywhere">
          {setups.error}
          <Button onClick={setups.refresh}>Try again</Button>
        </div>
      )}
      {offline ? (
        <p>Connect to {inSentence(name)} to see its agents.</p>
      ) : list.status === "loading" ? (
        <p role="status">Loading agents…</p>
      ) : list.status === "failed" ? (
        <div role="alert">
          {list.message} <Button onClick={reload}>Try again</Button>
        </div>
      ) : (
        <SettingsGroup title={name}>
          {agents.map((agent) => {
            const open = opened === agent.id;
            const off = isOff(preferences.value, agent.id);
            const detailId = `${detailIds}-${agent.id}`;
            return (
              <div
                key={agent.id}
                role="group"
                aria-label={agent.name}
                {...{ [settingNameMark]: agentSettingName(agent.id) }}
              >
                <div className="action-row flex flex-wrap items-center gap-3 px-3.5 py-1.5">
                  <div className="min-w-0 flex-1 basis-48 wrap-anywhere">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        aria-expanded={open}
                        aria-controls={open ? detailId : undefined}
                        aria-label={`${agent.name} settings and models`}
                        className="-ml-1 flex size-6 items-center justify-center rounded-row text-muted hover:bg-hover"
                        onClick={() => setOpened(open ? null : agent.id)}
                      >
                        <ChevronRight
                          aria-hidden
                          className={"size-4 transition-transform " + (open ? "rotate-90" : "")}
                        />
                      </button>
                      <span
                        title={states[agent.state]}
                        className={
                          "flex items-center gap-2 text-ui font-medium " +
                          (agent.state === "ready" ? "" : "text-muted grayscale")
                        }
                      >
                        <AgentMark agent={agent.id} />
                        {agent.name}
                      </span>
                      <span className="sr-only">{states[agent.state]}</span>
                      {agent.version && (
                        <span className="font-code text-small text-muted">{agent.version}</span>
                      )}
                      {off && <Badge>Turned off</Badge>}
                    </div>
                    {agent.message && <p className="mt-1 text-small text-muted">{agent.message}</p>}
                  </div>
                  {actions(agent)}
                </div>
                {open && <AgentDetail id={detailId} agent={agent} preferences={preferences} />}
              </div>
            );
          })}
        </SettingsGroup>
      )}
      {selection && (
        <SetupDialog
          key={selection.run?.summary.id ?? selection.action}
          setups={setups}
          selection={selection}
          machine={inSentence(name)}
          select={select}
          list={list}
          reload={reload}
        />
      )}
    </>
  );
}
