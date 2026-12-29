import type { UsageSource } from "@whaleshark/protocol";
import type { SessionSource, SettingsChange } from "../sessions";
import { listNames } from "../settings";

/** A computer whose server asks before it reads usage outside Whaleshark. */
export interface ChoiceComputer {
  id: string;
  name: string;
  source: SessionSource;
  /** What it could read. */
  sources: readonly UsageSource[];
  answers: Readonly<Record<string, boolean>>;
}

export interface Listed {
  agent: string;
  name: string;
  history: boolean;
  limits: boolean;
  computers: ChoiceComputer[];
}

/** The agents in the order of the computers’ lists, each with the computers where it is wanted. */
function listed(
  computers: readonly ChoiceComputer[],
  wanted: (answer: boolean | undefined) => boolean,
): Listed[] {
  const rows = new Map<string, Listed>();
  for (const computer of computers)
    for (const { agent, name, history, limits } of computer.sources) {
      const row = rows.get(agent) ?? { agent, name, history: false, limits: false, computers: [] };
      rows.set(agent, row);
      if (!wanted(computer.answers[agent])) continue;
      row.history ||= history;
      row.limits ||= limits;
      row.computers.push(computer);
    }
  return [...rows.values()].filter((row) => row.computers.length > 0);
}

/** The agents that nobody answered, one row for each, with the computers where that is so. */
export const waitingAgents = (computers: readonly ChoiceComputer[]) =>
  listed(computers, (answer) => answer === undefined);

export function sourceWords({ history, limits }: Pick<UsageSource, "history" | "limits">) {
  if (history && limits) return "Saved conversations and plan limits";
  return history ? "Saved conversations" : "Plan limits";
}

/** The change that answers for some agents of a computer and leaves every other answer alone. */
export const answersFor = (
  answers: ChoiceComputer["answers"],
  given: Readonly<Record<string, boolean>>,
): SettingsChange => ({
  usageSources: { ...answers, ...given },
  changed: { usageSources: Object.keys(given) },
});

function named(rows: readonly Listed[], others: readonly Listed[]) {
  return listNames(
    rows.map(({ agent, name, computers }) =>
      others.some((row) => row.agent === agent)
        ? `${name} on ${listNames(computers.map((computer) => computer.name))}`
        : name,
    ),
  );
}

/**
 * Says which agents are read outside Whaleshark, or with `filter` whether that one is. Undefined
 * when there is nothing to read.
 */
export function countedWords(
  computers: readonly ChoiceComputer[],
  filter?: { agent: string; name: string },
) {
  const all = listed(computers, () => true);
  if (!all.length) return undefined;
  const ofFilter = ({ agent }: Listed) => !filter || agent === filter.agent;
  const read = listed(computers, (answer) => answer === true).filter(ofFilter);
  const refused = listed(computers, (answer) => answer !== true).filter(ofFilter);
  if (filter && !read.length)
    return `${refused[0]?.name ?? filter.name} is not read outside Whaleshark. Its sessions in Whaleshark count.`;
  const isRead = read.length
    ? `Also read outside Whaleshark: ${named(read, refused)}.`
    : "Only sessions in Whaleshark count.";
  return refused.length ? `${isRead} Not read: ${named(refused, read)}.` : isRead;
}
