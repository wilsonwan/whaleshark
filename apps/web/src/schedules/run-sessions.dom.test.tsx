import { act, screen, waitFor, within } from "@testing-library/react";
import {
  projectRelocationFeature,
  keepRunsFeature,
  type Schedule,
  type ScheduleRun,
} from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { currentView, getHistory, goBack, showView } from "../history";
import { writeSavedSetting } from "../saved-settings";
import { openSession } from "../sessions";
import { renderApp } from "../test/app";
import { connectedState, fakeServer, flush, result, sessionEntity, sourceOf } from "../test/server";
import { id, run, sample, summary } from "./fixtures";

const automation: Schedule = {
  ...sample,
  enabled: true,
  target: { kind: "new", project: "p1", agent: "fake", mode: "auto" } as Schedule["target"],
};
const ran = summary();
ran.data.lastRun = { outcome: "started", at: 1 };
const asks = { state: "needs-you", request: { id: "q", at: 1, seq: 1, kind: "command" } };
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const sidebar = () => within(document.querySelector<HTMLElement>(".session-lists")!);
const entry = () =>
  within(screen.getByRole("navigation", { name: "Pages" })).getByRole("button", {
    name: "Automations",
  });
const view = () => currentView(getHistory());

async function begin(
  sessions: Record<string, object>,
  features: string[] = [keepRunsFeature],
  target = automation.target,
) {
  const fake = fakeServer(connectedState(1, "1", ["schedule-checks", ...features]));
  const source = sourceOf(fake);
  await flush();
  const entities = Object.entries(sessions).map(([key, data]) => sessionEntity(key, 1, data));
  fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [...entities, ran] });
  await flush();
  const { user } = renderApp({ source });
  let seq = 1;
  const change = (key: string, data: object) =>
    act(async () => {
      seq += 1;
      fake.changed(1, "e", seq - 1, seq, [sessionEntity(key, seq, data)]);
      await flush();
    });
  const remove = () =>
    act(async () => {
      seq += 1;
      fake.changed(1, "e", seq - 1, seq, [{ kind: "schedule", id, seq, data: { removed: true } }]);
      await flush();
    });
  const know = () =>
    act(async () => {
      fake.replyTo("schedules.get", result({ schedule: { ...automation, target } }));
      await flush();
    });
  const showRuns = async (runs: ScheduleRun[]) => {
    act(() => showView({ kind: "schedules", machine: "local", id }));
    await know();
    await act(async () => {
      fake.replyTo("schedules.runs", result({ runs, more: false }));
      await flush();
    });
  };
  return { fake, source, user, change, remove, know, showRuns };
}

const started = (n: number, session: string): ScheduleRun => ({
  ...run(n),
  outcome: "started",
  session,
});

const inSidebar = (key: string) => sidebar().queryByText(`Title ${key}`) !== null;

test("the list holds the person's own sessions and none that a run started", async () => {
  const { change, remove } = await begin({
    mine: {},
    continued: {},
    run: { schedule: id },
    helper: { parent: "run" },
    offspring: { startedBy: "run" },
  });
  expect(["mine", "continued", "offspring", "run", "helper"].map(inSidebar)).toEqual([
    true,
    true,
    true,
    false,
    false,
  ]);
  await change("run", { schedule: id, kept: true });
  expect(inSidebar("run")).toBe(true);
  await change("run", { schedule: id });
  expect(inSidebar("run")).toBe(false);
  await remove();
  expect(inSidebar("run")).toBe(true);
});

test("an archived failed run is found after reopening with an empty directory", async () => {
  const { user, fake, know } = await begin({});
  act(() => entry().click());
  await know();
  await act(async () => {
    fake.replyTo("schedules.runs", result({ runs: [started(1, "past")], more: false }));
    await flush();
  });
  await act(async () => {
    fake.replyTo(
      "sessions.get",
      result({
        epoch: "e",
        sessions: [
          sessionEntity("past", 1, { schedule: id, created: 2, state: "error", archivedAt: 3 }),
        ],
        missing: [],
      }),
    );
    await flush();
  });
  expect(button(/^Review builds, /).textContent).toContain("Last run failed");
  await user.click(screen.getByRole("combobox", { name: "Show" }));
  await user.click(await screen.findByRole("option", { name: "Last run failed" }));
  expect(button(/^Review builds, /).dataset["tone"]).toBe("failed");
});

test("a failed agent turn shows in the list and under Last run failed", async () => {
  const { user, change, know } = await begin({
    previous: { schedule: id, created: 0, state: "error" },
    latest: { schedule: id, created: 2, state: "error" },
  });
  act(() => entry().click());
  await know();
  expect(button(/^Review builds, /).textContent).toContain("Last run failed");
  await user.click(screen.getByRole("combobox", { name: "Show" }));
  await user.click(await screen.findByRole("option", { name: "Last run failed" }));
  expect(button(/^Review builds, /).dataset["tone"]).toBe("failed");
  await change("latest", { schedule: id, created: 2, state: "done" });
  expect(screen.queryByRole("button", { name: /^Review builds, / })).toBeNull();
});

test("an earlier run keeps working while the latest needs approval", async () => {
  const { know } = await begin({
    previous: { schedule: id, created: 0, state: "working" },
    latest: { schedule: id, created: 2, ...asks },
  });
  act(() => entry().click());
  await know();
  const row = button(/^Review builds, /);
  expect(row.textContent).toContain("Needs you");
  expect(row.getAttribute("aria-label")).toContain("Working");
  expect(row.dataset["tone"]).toBe("asks");
});

test("an earlier request stays announced when the latest run finishes", async () => {
  const { change, know } = await begin({
    previous: { schedule: id, created: 0, ...asks },
    latest: { schedule: id, created: 2, state: "working" },
  });
  act(() => entry().click());
  await know();
  await change("latest", { schedule: id, created: 2, state: "done" });
  const row = button(/^Review builds, /);
  expect(row.textContent).toContain("Done");
  expect(row.getAttribute("aria-label")).toContain("Needs you");
  expect(row.dataset["tone"]).toBe("asks");
});

test("a run that waits is marked at Automations and on its automation, and not in the list", async () => {
  const { change, know } = await begin({ mine: {}, run: { schedule: id, state: "working" } });
  expect(entry().querySelector('[data-mark="working"]')).toBeTruthy();
  await change("run", { schedule: id, ...asks });
  expect(entry().querySelector('[data-mark="asks"]')).toBeTruthy();
  expect(entry().getAttribute("aria-description")).toBe("A run of an automation needs you");
  expect(inSidebar("run")).toBe(false);
  act(() => entry().click());
  await know();
  expect(button(/^Review builds, /).textContent).toContain("Needs you");
  await change("run", { schedule: id, state: "done" });
  expect(entry().querySelector("[data-mark]")).toBeNull();
});

test("a run that waits shows though the entry is turned off or the sidebar is closed", async () => {
  writeSavedSetting("sidebar.automations", false);
  const { user, change } = await begin({ run: { schedule: id, ...asks } });
  expect(entry().querySelector('[data-mark="asks"]')).toBeTruthy();
  await user.click(button("Sidebar"));
  expect(button("Sidebar, A run of an automation needs you")).toBeTruthy();
  await change("run", { schedule: id, state: "done" });
  await user.click(button("Sidebar"));
  expect(screen.queryByRole("button", { name: "Automations" })).toBeNull();
});

test("the search finds a run and says that it is one of an automation", async () => {
  const { user } = await begin({ mine: {}, run: { schedule: id, state: "done" } });
  await user.click(button("Search"));
  const found = () => screen.getAllByRole("option").map((option) => option.textContent);
  expect(found().some((text) => text?.includes("Title run"))).toBe(false);
  await user.keyboard("Title");
  await waitFor(() =>
    expect(found().find((text) => text?.includes("Title run"))).toContain("Automation"),
  );
  expect(found().find((text) => text?.includes("Title mine"))).not.toContain("Automation");
});

test("a subagent of a run that waits is marked too", async () => {
  await begin({ run: { schedule: id, state: "done" }, helper: { parent: "run", ...asks } });
  expect(entry().querySelector('[data-mark="asks"]')).toBeTruthy();
});

test("a waiting session still opens after 200 later checks leave no work", async () => {
  const { user, showRuns, change } = await begin({
    first: { schedule: id, ...asks },
    second: { schedule: id, state: "working" },
    finished: { schedule: id, state: "done" },
  });
  expect(entry().querySelector('[data-mark="asks"]')).toBeTruthy();
  await showRuns(
    Array.from({ length: 200 }, (_, i) => ({
      ...run(201 - i),
      outcome: "no-work" as const,
      manual: false,
      endedAt: 201 - i,
    })),
  );
  const rows = within(screen.getByRole("region", { name: "Runs" }));
  expect(rows.getByText(/Title second$/)).toBeTruthy();
  expect(rows.queryByText(/Title finished$/)).toBeNull();
  await change("second", { schedule: id, state: "done" });
  expect(rows.queryByText(/Title second$/)).toBeNull();
  await user.click(rows.getByText(/Title first$/));
  expect(view()).toEqual({ kind: "session", id: "first" });
});

test("each run says how it stands, and one press opens its session under its automation", async () => {
  const { user, showRuns } = await begin({
    works: { schedule: id, state: "working" },
    waits: { schedule: id, ...asks },
    ended: { schedule: id, state: "done" },
    broke: { schedule: id, state: "error" },
  });
  await showRuns([
    started(4, "waits"),
    started(3, "works"),
    started(2, "ended"),
    started(1, "broke"),
  ]);
  const rows = within(screen.getByRole("region", { name: "Runs" }));
  expect(rows.getAllByRole("button").map((row) => row.textContent)).toEqual([
    "Needs you · Title waits",
    "Working · Title works",
    "Done · Title ended",
    "Failed · Title broke",
  ]);
  await user.click(rows.getByRole("button", { name: /^Needs you/ }));
  expect(view()).toEqual({ kind: "session", id: "waits" });
  expect(entry().getAttribute("aria-current")).toBeTruthy();
  await user.click(
    within(screen.getByRole("main")).getByRole("button", { name: /^Automations: Review builds/ }),
  );
  expect(view()).toEqual({ kind: "schedules", machine: "local", id });
});

test("Back from a run leads to its automation, wherever the run was opened", async () => {
  const { source } = await begin({ mine: {}, run: { schedule: id, state: "done" } });
  act(() => showView({ kind: "session", id: "mine" }));
  act(() =>
    openSession(
      source,
      source.getState()!.sessions.find((row) => row.id === "run")!,
    ),
  );
  expect(view()).toEqual({ kind: "session", id: "run" });
  act(goBack);
  expect(view()).toEqual({ kind: "schedules", machine: "local", id });
  act(goBack);
  expect(view()).toEqual({ kind: "session", id: "mine" });
});

test("the menu of a run keeps it in the list and takes it out again", async () => {
  const { fake, user, change } = await begin({ run: { schedule: id, state: "done" } });
  act(() => showView({ kind: "session", id: "run" }));
  await user.click(button("Session menu"));
  expect(screen.queryByRole("menuitem", { name: "Pin" })).toBeNull();
  await user.click(await screen.findByRole("menuitem", { name: "Keep in the list" }));
  const request = fake.requests.find(({ method }) => method === "sessions.keep");
  expect(request?.params).toEqual({ session: "run", kept: true });
  await act(async () => fake.replyTo("sessions.keep", result({})));
  await change("run", { schedule: id, state: "done", kept: true });
  expect(inSidebar("run")).toBe(true);
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await user.click(button("Session menu"));
  expect(await screen.findByRole("menuitem", { name: "Take out of the list" })).toBeTruthy();
});

test("a server that cannot keep a run gets no entry for it", async () => {
  const { user } = await begin({ run: { schedule: id, state: "done" } }, []);
  act(() => showView({ kind: "session", id: "run" }));
  await user.click(button("Session menu"));
  expect(await screen.findByRole("menuitem", { name: /^Rename/ })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "Keep in the list" })).toBeNull();
});

test.each([true, false])(
  "a failed automation checks whether its folder is still missing (%s)",
  async (missing) => {
    const { fake, showRuns } = await begin(
      { s: { project: "p2" } },
      [projectRelocationFeature],
      missing ? automation.target : { kind: "self", session: "s" },
    );
    await showRuns([{ ...run(1), outcome: "failed", reason: "its folder does not exist" }]);
    expect(fake.requests.find(({ method }) => method === "projects.missing")?.params).toEqual({
      project: missing ? "p1" : "p2",
    });
    await act(async () => fake.replyTo("projects.missing", result({ missing })));
    expect(Boolean(screen.queryByRole("button", { name: "Choose another place" }))).toBe(missing);
  },
);
