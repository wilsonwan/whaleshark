import { useUpdateAll } from "./UpdateAll";
import { useRef, useState } from "react";
import { AgentMark } from "../agent-line";
import { canRun, type AgentList } from "../new-session";
import { useSourceState, type Agent } from "../sessions";
import { Button } from "../ui/Button";
import { InstallNote, installWords } from "./InstallNote";
import { isOff } from "./preferences";
import { offers, states, stateWords } from "./setup";
import { useSetupHere } from "./setup-here";
import { InstallState, SetupActions } from "./SetupActions";

const isReady = (agent: Agent) => canRun(agent) && !agent.signInUnknown;

/** The agents of the source's computer in rows: each is ready or has what gets it ready. */
export function AgentRows({
  agents,
  list,
  place,
}: {
  agents: readonly Agent[];
  list: AgentList;
  /** The computer the agents are on, as it reads inside a sentence. */
  place: string;
}) {
  const rows = useRef<HTMLDivElement>(null);
  const [all, showAll] = useState(false);
  const { setups, open, dialog, failure } = useSetupHere({
    list,
    place,
    focusInstead: () => rows.current,
  });
  const preferences = useSourceState()?.settings?.agentPreferences;
  const wanted = agents.filter(({ id }) => !isOff(preferences, id));
  const found = wanted.filter((agent) => agent.state !== "missing" || setups.installing(agent.id));
  const missing = wanted.filter((agent) => !found.includes(agent));
  const shown = all || !found.length ? [...found, ...missing] : found;
  return (
    <div ref={rows} tabIndex={-1} className="flex flex-col outline-none">
      {useUpdateAll(setups, shown)}
      {shown.map((agent) => {
        const ready = isReady(agent);
        const words = installWords(setups, agent, agents);
        const { install, signIn } = offers(agent);
        const hasButton = setups.status !== "unsupported" && !!(install || signIn);
        return (
          <div
            key={agent.id}
            role="group"
            aria-label={agent.name}
            className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 py-1"
          >
            <AgentMark agent={agent.id} size="size-6" />
            <span className="min-w-24 flex-1 text-ui wrap-anywhere">{agent.name}</span>
            {words ? (
              <InstallState words={words} />
            ) : ready ? (
              <span className="text-small text-muted">{states.ready}</span>
            ) : agent.state === "unknown" || !hasButton ? (
              <span className="min-w-0 text-small text-muted wrap-anywhere">
                {agent.message ?? stateWords(agent)}
              </span>
            ) : null}
            {!ready && (
              <SetupActions
                agent={agent}
                agents={agents}
                setups={setups}
                select={open}
                look="single"
              />
            )}
            <InstallNote
              agent={agent}
              setups={setups}
              look="single"
              hasActions={!ready}
              className="basis-full pl-9"
            />
          </div>
        );
      })}
      {shown.length < wanted.length && (
        <Button
          variant="quiet"
          size="small"
          className="-ml-3 self-start"
          onClick={() => showAll(true)}
        >
          More agents
        </Button>
      )}
      {failure && (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {failure}
        </p>
      )}
      {dialog}
    </div>
  );
}
