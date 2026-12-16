import { expect, test } from "vite-plus/test";
import { byUse, noteCommand, noteSession, openedSessions, recentSessions } from "./recent";

test("sessions are kept most recent first without repeats", () => {
  noteSession("a", 1);
  noteSession("b", 2);
  noteSession("a", 3);
  expect(openedSessions()).toEqual([
    { id: "a", at: 3 },
    { id: "b", at: 2 },
  ]);
});

test("commands run most often come first, the rest keep their order", () => {
  noteCommand("c");
  noteCommand("c");
  noteCommand("b");
  expect(byUse([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }]).map((c) => c.id)).toEqual([
    "c",
    "b",
    "a",
    "d",
  ]);
});

test("unreadable storage reads as nothing used", () => {
  localStorage.setItem("whaleshark.palette.sessions", "{not json");
  expect(openedSessions()).toEqual([]);
});

test("recent sessions leave out the open one and the ones no longer known", () => {
  const opened = [
    { id: "c", at: 4 },
    { id: "gone", at: 3 },
    { id: "a", at: 2 },
    { id: "b", at: 1 },
  ];
  const sessions = [{ id: "a" }, { id: "b" }, { id: "c" }];
  expect(recentSessions(sessions, opened, "c").map(({ session, at }) => [session.id, at])).toEqual([
    ["a", 2],
    ["b", 1],
  ]);
  expect(recentSessions(sessions, opened, undefined, 1).map(({ session }) => session.id)).toEqual([
    "c",
  ]);
});
