import type { Session } from "../sessions";
import type { AgentChoice } from "./starting";

const startedByPerson = ({ parent, startedBy, schedule }: Session) =>
  !parent && !startedBy && !schedule;

/** What the newest session that a person started runs with. */
export function lastUsed(sessions: readonly Session[]): AgentChoice | null {
  const newest = sessions.reduce<Session | null>(
    (best, row) => (startedByPerson(row) && row.created > (best?.created ?? -1) ? row : best),
    null,
  );
  return (
    newest && {
      agent: newest.agent,
      model: newest.model,
      level: newest.thinkingLevel,
      fast: newest.fast ?? false,
    }
  );
}
