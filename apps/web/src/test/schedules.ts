import type { Schedule } from "@whaleshark/protocol";
import type { Row, Schedules } from "../schedules";
import type { SessionSource } from "../sessions";

export const mondays: Schedule["trigger"] = {
  kind: "time",
  time: {
    kind: "daily",
    times: ["09:00"],
    days: ["mon"],
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  },
};

const byPerson: Schedule["createdBy"] = { kind: "person" };
export const madeBy = (session: string): Schedule["createdBy"] => ({ kind: "agent", session });
export const continues = (session: string): Schedule["target"] => ({ kind: "self", session });
export const newSessionIn = (project: string): Schedule["target"] => ({
  kind: "new",
  project,
  agent: "sample-ready",
  mode: "auto",
});

export const automation = (fields: Partial<Schedule> = {}): Schedule => ({
  id: "a".repeat(22),
  name: "Check the dependencies",
  prompt: "Check the dependencies.",
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
  nextDueAt: null,
  disabledReason: null,
  target: continues("chat"),
  createdBy: byPerson,
  modeCap: null,
  trigger: mondays,
  check: null,
  ...fields,
});

/** How the directory says an automation. */
export const automationRow = (
  { id, enabled, nextDueAt, updatedAt }: Schedule,
  seq = 1,
  lastRun: Row["data"]["lastRun"] = null,
): Row => ({
  kind: "schedule",
  id,
  seq,
  data: { enabled, nextDueAt, updatedAt, lastRun },
});

const storeOf = (source: SessionSource): Schedules => source.schedules!;

/** Makes an automation in the sample source, also one that an agent made. */
export async function schedule(
  source: SessionSource,
  fields: Partial<Omit<Schedule, "id">> = {},
): Promise<string> {
  const { name, prompt, enabled, target, trigger, createdBy } = automation(fields);
  const params = { name, prompt, enabled, target, trigger, createdBy };
  const made = await storeOf(source).write(undefined, "schedules.create", params);
  if (fields.nextDueAt !== undefined || !enabled)
    changeRow(source, made.schedule.id, { nextDueAt: fields.nextDueAt ?? null });
  return made.schedule.id;
}

/** Changes what the directory says of an automation, as when it ran. */
export function changeRow(source: SessionSource, id: string, data: Partial<Row["data"]>) {
  const row = storeOf(source).snapshot().rows.get(id)!;
  storeOf(source).apply([{ ...row, seq: row.seq + 1, data: { ...row.data, ...data } }]);
}
