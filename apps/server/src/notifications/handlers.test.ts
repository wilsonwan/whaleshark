import type { Entity } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { Directory } from "../directory.ts";
import { TestClock } from "../test-sessions.ts";
import { notificationHandlers } from "./handlers.ts";

type Subscribe = ReturnType<typeof notificationHandlers>["handlers"]["notifications.subscribe"];

const id = "a".repeat(22);
const schedule = (outcome: string, at: number) =>
  ({
    kind: "schedule",
    id,
    data: { enabled: true, nextDueAt: null, updatedAt: 1, lastRun: { outcome, at } },
  }) as Omit<Entity, "seq">;

function subscriber(subscribe: Subscribe, features: string[]) {
  const events: unknown[] = [];
  const call = {
    features,
    sendEvent: (_: string, data: unknown) => events.push(data),
    subscribe: () => undefined,
  } as unknown as Parameters<Subscribe>[1];
  const reply = subscribe({} as never, call) as { notifications: unknown[] };
  return { events, reply };
}

test("only a client that announced automation notifications gets them", () => {
  const directory = new Directory("epoch");
  const subscribe = notificationHandlers(directory, new TestClock(), () => undefined).handlers[
    "notifications.subscribe"
  ];
  directory.put(schedule("starting", 1) as never);
  const older = subscriber(subscribe, []);
  const newer = subscriber(subscribe, ["automation-notifications"]);
  directory.put(schedule("failed", 1) as never);
  expect(older.events).toEqual([]);
  expect(newer.events).toEqual([
    {
      epoch: "epoch",
      notification: expect.objectContaining({ schedule: id, cause: "automation-failed" }),
    },
  ]);
  expect(subscriber(subscribe, []).reply.notifications).toEqual([]);
  expect(subscriber(subscribe, ["automation-notifications"]).reply.notifications).toHaveLength(1);
});

test("only a client that announced notices of changes gets them, for a day", () => {
  const directory = new Directory("epoch");
  const clock = new TestClock();
  const { handlers, say } = notificationHandlers(directory, clock, () => undefined);
  const subscribe = handlers["notifications.subscribe"];
  const older = subscriber(subscribe, ["guest-notices"]);
  const newer = subscriber(subscribe, ["change-notices"]);
  const notice = { change: "device-1", cause: "device-let-in", title: "Pixel was let in" };
  say(notice);
  expect(older.events).toEqual([]);
  expect(newer.events).toMatchObject([{ notification: { ...notice, request: null } }]);
  expect(subscriber(subscribe, ["change-notices"]).reply.notifications).toHaveLength(1);
  clock.advance(24 * 60 * 60_000 + 1);
  expect(subscriber(subscribe, ["change-notices"]).reply.notifications).toEqual([]);
});
