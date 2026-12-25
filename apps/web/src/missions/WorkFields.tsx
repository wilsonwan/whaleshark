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
  from,
  error,
  onChange,
}: {
  value: Work;
  from: ReturnType<typeof useStartingAgent>;
  error?: string | undefined;
  onChange: (value: Partial<Work>) => void;
}) {
  return (
    <>
      <AgentLine
        label="Model of its sessions"
        from={from}
        value={worker}
        error={error}
        onChange={(worker) => onChange({ worker })}
      />
      <Line label="Sessions at once">
        <Stepper
          name="Sessions at once"
          text={String(maxSessions)}
          smaller={maxSessions > 1 ? maxSessions - 1 : undefined}
          larger={maxSessions < missionLimits.sessions ? maxSessions + 1 : undefined}
          onValueChange={(maxSessions) => onChange({ maxSessions })}
        />
      </Line>
      <Line label="Has no end" hint="It goes on until you archive it">
        <Switch
          aria-label="Has no end"
          checked={endless}
          onCheckedChange={(endless) => onChange({ endless })}
        />
      </Line>
    </>
  );
}
