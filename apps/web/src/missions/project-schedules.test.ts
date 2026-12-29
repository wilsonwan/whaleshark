import { expect, test } from "vite-plus/test";
import { automation, automationRow, continues, madeBy, newSessionIn } from "../test/schedules";
import { friends, missionId } from "../test/missions";
import { session } from "../test/sessions";
import {
  belongsTo,
  byNextRun,
  sameSessions,
  sessionsOfProject,
  type ScheduledItem,
} from "./project-schedules";

const machine = "local";
const garden = "garden".padEnd(22, "_");
const away = "machine-1";

/** The project of the friends, in a list whose ids have the computer in front or not. */
function sessionsIn(isMerged: boolean) {
  const { mission } = friends();
  const whole = (id: string) => (isMerged ? `${machine}/${id}` : id);
  const marked = { mission: { id: missionId } };
  const all = [
    session(whole("chat"), marked),
    session(whole("older"), marked),
    session(whole("mine")),
    session(whole("bed"), { mission: { id: garden } }),
    { ...session(isMerged ? `${away}/far` : "far", marked), machine: away },
  ];
  const parts = mission.parts!.map((part) =>
    part.title === "Leave the hub" ? { ...part, session: "archived" } : part,
  );
  return sessionsOfProject({ mission: mission.mission, parts }, { machine, all, whole });
}

const person = { kind: "person" } as const;
const cases = [
  ["made by the coordinator for itself", madeBy("chat"), continues("chat"), true],
  ["made by the coordinator for a new session", madeBy("chat"), newSessionIn("p1"), true],
  ["made by a thread", madeBy("laptop"), continues("laptop"), true],
  ["made by a thread that is done", madeBy("pairing"), continues("pairing"), true],
  ["made by a thread that is archived", madeBy("archived"), newSessionIn("p1"), true],
  ["made by a session with the mark alone", madeBy("older"), continues("older"), true],
  ["made by an ordinary session", madeBy("mine"), continues("mine"), false],
  ["made by an ordinary session for a thread", madeBy("mine"), continues("laptop"), true],
  ["made by the person for the coordinator", person, continues("chat"), true],
  ["made by the person for a thread", person, continues("laptop"), true],
  ["made by the person for an ordinary session", person, continues("mine"), false],
  ["made by the person in the same folder", person, newSessionIn("p1"), false],
  ["of another project", madeBy("bed"), continues("bed"), false],
  ["of a session on another computer", madeBy("far"), continues("far"), false],
  ["whose ids have the computer in front", madeBy("local/chat"), continues("local/chat"), false],
] as const;

for (const isMerged of [false, true])
  test.each(cases)(
    `an automation %s, merged list: ${isMerged}`,
    (_, createdBy, target, belongs) => {
      expect(belongsTo(automation({ createdBy, target }), sessionsIn(isMerged))).toBe(belongs);
    },
  );

test("the sessions of a project are the same until one of them is another", () => {
  const own = sessionsIn(false);
  const again = { ...own, ids: new Set(own.ids) };
  expect(sameSessions(own, again)).toBe(true);
  again.ids.delete("chat");
  expect(sameSessions(own, again)).toBe(false);
  again.ids.add("mine");
  expect(sameSessions(own, again)).toBe(false);
});

test("those that will run come first, then those without a next time, then those that are off", () => {
  const item = (id: string, name: string, enabled: boolean, nextDueAt: number | null) => {
    const value = { ...automation({ id, name, enabled, nextDueAt }), waiting: false };
    return { row: automationRow(value), value } satisfies ScheduledItem;
  };
  const items = [
    item("1", "Off, first by name", false, null),
    item("2", "Zoo", false, null),
    item("3", "Once, finished", true, null),
    item("4", "Late", true, 300),
    item("6", "Same", true, 200),
    item("5", "Same", true, 200),
    item("7", "Equal time", true, 200),
    item("8", "Soon", true, 100),
    item("9", "A time but off", false, 50),
  ];
  expect(
    items
      .sort(byNextRun)
      .map(({ row }) => row.id)
      .join(""),
  ).toBe("875643912");
});
