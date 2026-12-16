import { act, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { showView } from "../history/history";
import { listAgents } from "../new-session/agents";
import { createMockSource, sampleAgents } from "../sessions/mock";
import { ok } from "../sessions/project-actions";
import { agentWith } from "../test/agents";
import { renderApp } from "../test/app";
import { project, session, T0, useFakeClock, hour, day } from "../test/sessions";
import { duration, resetTime } from "./LimitStop";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

test("reset times use the local date and duration, never assuming capacity returned", () => {
  vi.stubEnv("TZ", "Europe/London");
  const now = new Date(2026, 2, 18, 12).getTime();
  expect(resetTime(now + hour, now)).toBe("Resets at 13:00 (in 1h)");
  expect(resetTime(now + day + hour + 60_000, now)).toBe("Resets at 19 Mar 13:01 (in 1d 1h 1m)");
  expect(resetTime(now - 1, now)).toBe("Reset time passed");
  expect(resetTime(now, now)).toBe("Reset time passed");
  for (const value of [null, NaN, Infinity, -1, Number.MAX_SAFE_INTEGER])
    expect(resetTime(value, now)).toBe("Reset time not known");
  expect(duration(400 * day)).toBe("400d");
});

test("recorded limits, the server notice, automatic messages and another session’s message keep their order and labels", async () => {
  useFakeClock();
  const current = session("s");
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [current, session("parent")],
    timelines: {
      s: [
        { id: "first", kind: "turn-end", time: T0, outcome: "failed", error: "Ordinary failure" },
        {
          id: "second",
          kind: "turn-end",
          time: T0,
          outcome: "failed",
          error: "Request refused",
          limit: { resetsAt: null },
        },
        { id: "notice", kind: "notice", time: T0, text: "Continuing after the reset." },
        {
          id: "automatic",
          kind: "user",
          time: T0,
          text: "Continue the task.",
          automatic: "limit-reset",
        },
        { id: "person", kind: "user", time: T0, text: "My message" },
        {
          id: "child",
          kind: "user",
          time: T0,
          text: "Message from a session",
          from: { session: "parent" },
        },
        {
          id: "last",
          kind: "turn-end",
          time: T0,
          outcome: "failed",
          error: "Another refusal",
          limit: { resetsAt: T0 + hour },
        },
      ],
    },
  });
  renderApp({ source });
  await act(async () => showView({ kind: "session", id: "s" }));
  vi.spyOn(source, "listAgents").mockResolvedValue(ok([agentWith(sampleAgents[0]!.id, {})]));
  await act(async () => listAgents(source, true));
  const failures = screen.getAllByRole("article", { name: "Failed" });
  expect(failures[0]?.textContent).toBe("FailedOrdinary failureOpen Sample agent in Settings");
  expect(failures[1]?.textContent).toContain(
    "A usage limit stopped this turn. The reset time is not known.",
  );
  expect(failures[1]?.textContent).toContain("Request refused");
  expect(failures[2]?.textContent).toContain("Resets at 13:00 (in 1h)");
  const label = "Sent by Whaleshark after the limit reset";
  const automatic = screen.getByRole("article", { name: label });
  expect(automatic.textContent).toContain(label);
  expect(
    screen.getByRole("article", { name: "You" }).querySelector("[data-quote-body]")!.textContent,
  ).toBe("My message");
  expect(screen.getByRole("article", { name: /Message from Session parent/ })).toBeTruthy();
  const note = screen.getByRole("note", { name: "Session notice" });
  expect(note.textContent).toBe("Continuing after the reset.");
  expect(note.compareDocumentPosition(automatic) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("a completed job is not labelled as a limit reset", async () => {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s")],
    timelines: {
      s: [{ id: "job", kind: "user", time: T0, text: "Job finished", automatic: "job-ended" }],
    },
  });
  renderApp({ source });
  await act(async () => showView({ kind: "session", id: "s" }));
  expect(screen.getByText("Job finished")).toBeTruthy();
  const label = "Sent by Whaleshark after the limit reset";
  expect(screen.queryByRole("article", { name: label })).toBeNull();
  expect(screen.queryByText(label)).toBeNull();
});

test("the composer follows server actions and a cleared wait without sending or changing snooze", async () => {
  useFakeClock();
  const row = session("s", { state: "error", snoozedUntil: T0 + hour });
  const source = createMockSource({ projects: [project("p1")], sessions: [row] });
  const send = vi.spyOn(source, "send");
  const snooze = vi.spyOn(source, "snooze");
  renderApp({ source });
  await act(async () => showView({ kind: "session", id: "s" }));
  for (const action of ["continue", "snooze", "none"] as const) {
    act(() =>
      source.put({
        sessions: [
          { ...row, limitWait: { action, resetsAt: action === "none" ? null : T0 + hour } },
        ],
      }),
    );
    const stop = screen.getByText(/A usage limit stopped this turn/);
    if (action === "continue")
      expect(stop.textContent).toContain(
        "Continuation scheduled one minute after the reset. Sending a message cancels it.",
      );
    if (action === "snooze") expect(stop.textContent).toContain("Snoozed until the limit resets.");
    if (action === "none")
      expect(stop.textContent?.trim()).toBe(
        "A usage limit stopped this turn. The reset time is not known.",
      );
  }
  act(() =>
    source.put({ sessions: [session("s", { state: "working", snoozedUntil: T0 + hour })] }),
  );
  expect(screen.queryByText(/A usage limit stopped/)).toBeNull();
  expect(send).not.toHaveBeenCalled();
  expect(snooze).not.toHaveBeenCalled();
});
