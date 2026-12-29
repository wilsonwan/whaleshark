import type { Schedule, ScheduleRun } from "@whaleshark/protocol";
import { connectedState, fakeServer, flush, sessionEntity } from "../test/server";
import { createServerSource } from "../sessions/server-source";
import type { Row } from "./source";

export const id = "a".repeat(22);
export const sample: Schedule = {
  id,
  name: "Review builds",
  prompt: "Check\r\nchanges",
  enabled: false,
  createdAt: 1,
  updatedAt: 2,
  nextDueAt: null,
  disabledReason: "Timed out",
  target: { kind: "self", session: "s" },
  createdBy: { kind: "agent", session: "s" },
  modeCap: "auto",
  trigger: {
    kind: "time",
    time: {
      kind: "daily",
      times: ["07:00"],
      days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
      zone: "Europe/London",
    },
  },
  check: { script: "\t# \u202e\u200b\u001b\r\nexit 1\n", sha256: "b".repeat(64), approved: true },
};
export function summary(seq = 1, key = id): Row {
  return {
    kind: "schedule",
    id: key,
    seq,
    data: { enabled: false, updatedAt: 2, nextDueAt: null, lastRun: null },
  };
}
export function run(n: number): ScheduleRun {
  return {
    id: String(n).padStart(22, "0"),
    schedule: id,
    outcome: "starting",
    session: null,
    manual: true,
    startedAt: n,
    dueAt: n,
    endedAt: null,
    reason: null,
  };
}
export const connected = (n: number, ...more: string[]) =>
  connectedState(n, "1", ["schedule-checks", ...more]);
export async function setup(rows = [summary()], old = false, features: string[] = []) {
  const fake = fakeServer(old ? connectedState(1) : connected(1, ...features));
  const source = createServerSource(fake.server);
  await flush();
  fake.subscribed(1, {
    epoch: "e",
    seq: 1,
    reset: true,
    entities: [sessionEntity("s", 1, { schedule: id }), ...rows],
  });
  await flush();
  const store = source.schedules!;
  const requests = () => fake.requests.filter((r) => r.method.startsWith("schedules."));
  return { fake, source, store, requests };
}
