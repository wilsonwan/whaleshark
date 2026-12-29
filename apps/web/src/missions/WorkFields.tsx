import { missionLimits, type MissionAgent } from "@whaleshark/protocol";
import { Line } from "../schedules";
import { Stepper } from "../ui/Stepper";
import { Switch } from "../ui/Switch";
import { AgentLine, type useStartingAgent } from "./AgentLine";

export interface Work {
  worker: MissionAgent | null;
  maxSessions: number;
  endless: boolean;
}

/** How the sessions of a project work. */
export function WorkFields({
  value: { worker, maxSessions, endless },
  hasGoal,
  from,
  error,
  onChange,
}: {
  value: Work;
  /** Without a goal a project has no end. */
  hasGoal: boolean;
  from: ReturnType<typeof useStartingAgent>;
  error?: string | undefined;
  onChange: (value: Partial<Work>) => void;
}) {
  return (
    <>
      <div data-field="worker">
        <AgentLine
          label="Model of its sessions"
          from={from}
          value={worker}
          error={error}
          onChange={(worker) => onChange({ worker })}
        />
      </div>
      <Line label="Sessions at once">
        <Stepper
          name="Sessions at once"
          text={String(maxSessions)}
          smaller={maxSessions > 1 ? maxSessions - 1 : undefined}
          larger={maxSessions < missionLimits.sessions ? maxSessions + 1 : undefined}
          onValueChange={(maxSessions) => onChange({ maxSessions })}
        />
      </Line>
      <Line
        label="Has no end"
        hint={
          hasGoal
            ? "It goes on until you archive it"
            : "A project needs a goal before it can have an end"
        }
      >
        <Switch
          aria-label="Has no end"
          disabled={!hasGoal}
          checked={endless || !hasGoal}
          onCheckedChange={(endless) => onChange({ endless })}
        />
      </Line>
    </>
  );
}
