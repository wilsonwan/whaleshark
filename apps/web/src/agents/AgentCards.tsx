import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AgentMark } from "../agent-line";
import { canRun, listAgents, type AgentList } from "../new-session";
import { useConnection, useSource, type Agent } from "../sessions";
import { useSetting } from "../settings";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { cardLook, ChoiceCard, ChoiceCards } from "../ui/ChoiceCard";
import { agentPreferences, isOff, withSetup } from "./preferences";
import { states, stateWords } from "./setup";
import { InstallNote, installWords } from "./InstallNote";
import { InstallState, SetupActions } from "./SetupActions";
import { setupsOf } from "./setups";
import { SetupDialog, type Selection } from "./SetupDialog";

function stateText(agent: Agent, off: boolean): string {
  if (off) return "Turned off";
  if (agent.state === "unknown" || agent.signInUnknown) return agent.message ?? stateWords(agent);
  return stateWords(agent);
}

function Cards({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h3 className="text-small font-semibold">{title}</h3>
      <div className="grid items-start gap-2.5 @min-[28rem]:grid-cols-2">{children}</div>
    </section>
  );
}

/**
 * The agents of the source's connection as cards: a ready one to choose, and the others with what
 * gets them ready.
 */
export function AgentCards({
  agents,
  list,
  place,
  chosen,
  onChoose,
}: {
  agents: readonly Agent[];
  list: AgentList;
  /** The computer the agents are on, as it reads inside a sentence. */
  place: string;
  chosen: string | null;
  onChoose: (agent: string) => void;
}) {
  const source = useSource();
  const connection = useConnection();
  const setups = setupsOf(
    source,
    connection.source === "server" ? (connection.state.machine ?? "") : "",
  );
  useSyncExternalStore(setups.subscribe, setups.snapshot, setups.snapshot);
  const [selection, select] = useState<Selection | null>(null);
  const opener = useRef<Element | null>(null);
  const open = (next: Selection | null) => {
    if (!selection) opener.current = document.activeElement;
    select(next);
  };
  const cards = useRef<HTMLDivElement>(null);
  const preferences = useSetting(agentPreferences, true);
  const card = (agent: Agent) => {
    const off = isOff(preferences.value?.agentPreferences, agent.id);
    const words = installWords(setups, agent, agents);
    const icon = <AgentMark agent={agent.id} size="size-6" />;
    if (canRun(agent) && !agent.signInUnknown && !off)
      return (
        <ChoiceCard
          key={agent.id}
          value={agent.id}
          name={agent.name}
          detail={states.ready}
          icon={icon}
        />
      );
    return (
      <div
        key={agent.id}
        role="group"
        aria-label={agent.name}
        className={cx(cardLook, "flex-wrap")}
      >
        {icon}
        <div className="flex min-w-24 flex-1 flex-col">
          <span className="text-ui font-medium wrap-anywhere">{agent.name}</span>
          {words ? (
            <InstallState words={words} />
          ) : (
            <span className="text-small text-muted wrap-anywhere">{stateText(agent, off)}</span>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2 empty:hidden">
          {off ? (
            <Button
              size="small"
              disabled={preferences.disabled}
              aria-label={`Turn on ${agent.name}`}
              onClick={() =>
                void preferences.write(
                  withSetup(preferences.value, agent.id, (current) => ({
                    ...current,
                    off: undefined,
                  })),
                )
              }
            >
              Turn on
            </Button>
          ) : (
            <SetupActions
              agent={agent}
              agents={agents}
              setups={setups}
              select={open}
              look="single"
            />
          )}
        </div>
        <InstallNote agent={agent} setups={setups} className="basis-full" />
      </div>
    );
  };
  const found = agents.filter((agent) => agent.state !== "missing");
  const missing = agents.filter((agent) => agent.state === "missing");
  const failure = preferences.failure ?? (selection ? null : setups.error);
  return (
    <>
      <ChoiceCards
        ref={cards}
        aria-label="Agent for new sessions"
        value={chosen}
        onValueChange={onChoose}
        className="flex flex-col gap-5"
      >
        {found.length > 0 && <Cards title={`Found on ${place}`}>{found.map(card)}</Cards>}
        {missing.length > 0 && (
          <Cards title={found.length > 0 ? "You can also add" : "You can add"}>
            {missing.map(card)}
          </Cards>
        )}
      </ChoiceCards>
      {failure && (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {failure}
        </p>
      )}
      {selection && (
        <SetupDialog
          key={selection.run?.summary.id ?? selection.action}
          setups={setups}
          selection={selection}
          machine={place}
          select={select}
          list={list}
          reload={() => listAgents(source)}
          finalFocus={() =>
            (!opener.current?.isConnected &&
              cards.current?.querySelector<HTMLElement>("[role=radio][aria-checked=true]")) ||
            true
          }
        />
      )}
    </>
  );
}
