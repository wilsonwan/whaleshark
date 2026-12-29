import type { MissionAgent } from "@whaleshark/protocol";
import { useEffect, useRef, useState } from "react";
import { chosenModel } from "../../agent-line";
import { ComposerPicker, useModelsOf } from "../../new-session";
import { families, useSource } from "../../sessions";
import { Button } from "../../ui/Button";
import { cx } from "../../ui/classes";
import { whenListed } from "../acts";
import { agentIn, type useStartingAgent } from "../AgentLine";
import { Failure } from "../rows";
import { useSessionsOf, useThreads } from "../use";
import { changeThreads, otherThreads, useThreadsWork } from "./change-threads";
import { useSettings } from "./context";
import { Row } from "./Row";
import { useChoice, useField } from "./saving";
import { ThreadsQuestion } from "./ThreadsQuestion";

type Starting = ReturnType<typeof useStartingAgent>;
type Choice = Pick<MissionAgent, "model" | "thinkingLevel">;

function ModelChoice({
  from,
  value,
  keepsAgent,
  disabled,
  onChange,
  onOpenChange,
}: {
  from: Starting;
  value: MissionAgent;
  keepsAgent?: boolean;
  disabled: boolean;
  onChange: (value: MissionAgent) => void;
  onOpenChange?: (open: boolean) => void;
}) {
  const { isWide } = useSettings();
  const source = useSource();
  const agent = agentIn(from, value);
  const models = useModelsOf(source, agent, from.preset);
  const picker = useRef<HTMLDivElement>(null);
  return (
    <div className={cx("flex min-w-0 flex-wrap items-center gap-2", isWide && "justify-end")}>
      {value.model !== null && !disabled && (
        <Button
          size="small"
          variant="quiet"
          onClick={() => {
            picker.current?.querySelector("button")?.focus();
            onChange({ ...value, model: null, thinkingLevel: null });
          }}
        >
          Use default
        </Button>
      )}
      <div
        ref={picker}
        className={cx(
          "max-w-full min-w-0",
          !isWide && "order-first w-full [&_[data-picker=model]]:flex-1",
        )}
      >
        <ComposerPicker
          list={from.list}
          agent={agent}
          chosen={value.agent}
          models={models.list}
          model={value.model}
          level={value.thinkingLevel}
          mode={null}
          arrow
          filled
          keepsAgent={keepsAgent}
          disabled={disabled}
          onOpenChange={onOpenChange}
          onPick={({ agent, model, level }) => {
            const chosen = model === null ? null : chosenModel(agent, model);
            onChange({ agent, model: chosen, thinkingLevel: chosen === null ? null : level });
          }}
          retryAgents={from.reload}
          retryModels={models.reload}
        />
      </div>
    </div>
  );
}

/** The model that the session of the coordinator runs on. */
export function CoordinatorRow({ from }: { from: Starting }) {
  const { project, locked } = useSettings();
  const { coordinator } = project;
  const source = useSource();
  const session = coordinator?.archivedAt === null ? coordinator : undefined;
  const agent = coordinator?.agent ?? "";
  const { value, failure, choose } = useChoice<Choice>(
    {
      model: coordinator ? chosenModel(agent, coordinator.model) : null,
      thinkingLevel: coordinator?.thinkingLevel ?? null,
    },
    async ({ model, thinkingLevel }) => {
      if (!session) return { failure: "The coordinator has no session now." };
      const outcome = await source.setModel(session.id, model, thinkingLevel);
      if (!outcome.ok) return { failure: outcome.failure.message };
      await whenListed(source, () => {
        const now = families(source.getState()?.sessions).directory.get(session.id);
        return !now || chosenModel(agent, now.model) === model;
      });
      return undefined;
    },
  );
  return (
    <Row
      label="Coordinator’s model"
      hint={
        session || locked
          ? "Another agent is chosen under the message box of its chat."
          : "It cannot be chosen while the coordinator has no session."
      }
      failure={failure}
    >
      {(id) => (
        <div role="group" aria-labelledby={id}>
          <ModelChoice
            from={from}
            keepsAgent
            value={{ agent, ...value }}
            disabled={!session || locked !== undefined}
            onChange={choose}
          />
        </div>
      )}
    </Row>
  );
}

/** How long the question waits for a level that is chosen right after the model, in milliseconds. */
const settledMs = 1000;

/** The model that new threads get, with the question whether the open ones get it too. */
export function WorkerRow({ from }: { from: Starting }) {
  const { project, locked } = useSettings();
  const { key, machine, id } = project;
  const source = useSource();
  const threads = useThreads(machine, id);
  const sessions = useSessionsOf(machine);
  const [isNew, setNew] = useState(false);
  const [isOpen, setOpen] = useState(false);
  const [asked, ask] = useState<ReturnType<typeof otherThreads>>();
  const { value, failure, isSaving, choose } = useField("worker", () => setNew(true));
  const work = useThreadsWork(key);
  const row = useRef<HTMLDivElement>(null);
  const isSettled = isNew && !isOpen && !isSaving;
  const look = useRef<() => ReturnType<typeof otherThreads>>(null);
  useEffect(() => {
    look.current = () => otherThreads(threads, sessions.get, value);
  });
  useEffect(() => {
    if (!isSettled) return;
    const timer = setTimeout(() => {
      setNew(false);
      const found = look.current!();
      if (found.others.length) ask(found);
    }, settledMs);
    return () => clearTimeout(timer);
  }, [isSettled]);
  return (
    <div ref={row} className="flex min-w-0 flex-col gap-1.5">
      <Row
        label="Threads’ model"
        hint="What new threads work with. The coordinator can choose another one for a thread."
        failure={failure}
      >
        {(id) => (
          <div role="group" aria-labelledby={id}>
            <ModelChoice
              from={from}
              value={value}
              disabled={locked !== undefined}
              onChange={choose}
              onOpenChange={setOpen}
            />
          </div>
        )}
      </Row>
      {!!work?.running && (
        <p role="status" className="text-small text-muted">
          Changing the open threads…
        </p>
      )}
      {!!work?.failed.length && (
        <div className="flex flex-col items-start gap-1.5">
          <Failure>
            {`Not changed: ${work.failed.map(({ title, reason }) => `${title} (${reason})`).join(", ")}`}
          </Failure>
          <Button
            size="small"
            disabled={locked !== undefined}
            onClick={() => void changeThreads(key, source, work.failed, work.worker)}
          >
            Try again
          </Button>
        </div>
      )}
      {asked && (
        <ThreadsQuestion
          count={asked.others.length}
          ofOtherAgents={asked.ofOtherAgents}
          finalFocus={() => row.current?.querySelector<HTMLElement>("[data-picker=model]") ?? true}
          onChange={() => void changeThreads(key, source, asked.others, value)}
          onClose={() => ask(undefined)}
        />
      )}
    </div>
  );
}
