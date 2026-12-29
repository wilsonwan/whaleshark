import type { UsageSource } from "@whaleshark/protocol";
import { SwitchSetting, type Setting } from "../settings";
import { answersFor, sourceWords, type ChoiceComputer } from "./choice";

const settingFor = (agent: string, answers: ChoiceComputer["answers"]): Setting<boolean> => ({
  id: "usageSources." + agent,
  read: ({ usageSources }) => usageSources && usageSources[agent] === true,
  change: (allowed) => answersFor(answers, { [agent]: allowed }),
});

function reads({ name, history, limits }: UsageSource) {
  const saved = `Reads the conversations that ${name} saved by itself`;
  if (!limits) return saved;
  return history
    ? `${saved}, and asks it for the limits of your plan`
    : `Asks ${name} for the limits of your plan`;
}

/** Allows or refuses reading what an agent did outside Whaleshark, on one computer. */
export function SourcesSwitch({
  of,
  answers,
  machine,
  computer,
  among = false,
}: {
  of: UsageSource;
  /** Every answer of the computer. */
  answers: ChoiceComputer["answers"];
  /** The computer by its id, or the one of the page's source. */
  machine?: string;
  /** Names the computer where there are several. */
  computer?: string;
  /** Whether it stands among other agents, under words that say what it is about. */
  among?: boolean;
}) {
  const name = among ? of.name : "Usage outside Whaleshark";
  return (
    <SwitchSetting
      own={machine ?? true}
      computer={computer}
      name={computer ? `${name} on ${computer}` : name}
      description={among ? sourceWords(of) : `${reads(of)}. Sessions in Whaleshark always count.`}
      setting={settingFor(of.agent, answers)}
    />
  );
}
