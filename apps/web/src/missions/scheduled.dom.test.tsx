import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { resetProjectPanes } from "../layout";
import type { ConnectionStatus } from "../sessions";
import { currentView, getHistory, goBack, renderApp, showView } from "../test/app";
import { friends, missionId } from "../test/missions";
import { changeRow, continues, madeBy, mondays, newSessionIn, schedule } from "../test/schedules";
import { connectedState } from "../test/server";
import { createMockSource, session, useFakeClock } from "../test/sessions";
import { restoreRealTimers } from "../test/timers";
import { useThreads } from "./use";

vi.mock("./use", { spy: true });

beforeEach(() => useFakeClock());
afterEach(restoreRealTimers);

const gardenId = "garden".padEnd(22, "_");
const daily = "Daily project check";
const minute = 60_000;
const day = 24 * 60 * minute;

/** The project of the friends, whose coordinator has the automation of the sample, and one without any. */
function twoProjects() {
  const { sample, mission } = friends();
  const { mission: garden } = friends();
  Object.assign(garden, { parts: [], decisions: [], asks: [], files: {}, needsYou: 0 });
  Object.assign(garden.mission, { id: gardenId, title: "The garden", session: "garden" });
  const inGarden = session("garden", { state: "done", mission: { id: gardenId } });
  return createMockSource(
    { ...sample, sessions: [...sample.sessions, inGarden] },
    { missions: [mission, garden] },
  );
}
type Source = ReturnType<typeof twoProjects>;

const go = (id: string) => act(() => showView({ kind: "mission", machine: "local", id }));
const inPane = () => within(screen.getByRole("complementary", { name: "Project pane" }));
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const tab = (name: string | RegExp) => inPane().getByRole("tab", { name });
const tabs = () =>
  inPane()
    .getAllByRole("tab")
    .map((one) => one.getAttribute("aria-label")!.replace(/,.*/, ""));
const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const list = () => within(screen.getByRole("list", { name: "Scheduled work" }));
const names = () =>
  list()
    .getAllByRole("button")
    .map((row) => row.getAttribute("aria-label")!);
const row = (name: string) => list().getByRole("button", { name: new RegExp(`^${name}, `) });
const isChosen = (name: string) => tab(name).getAttribute("aria-selected") === "true";
const chooseTab = (project: string, tab: string, added: string[] = []) =>
  localStorage.setItem(
    "whaleshark.project-panes",
    JSON.stringify({ [`local/${project}`]: { tab, added } }),
  );

async function open(id = missionId, source: Source = twoProjects(), width?: number) {
  const app = renderApp({ source, ...(width !== undefined && { width }) });
  go(id);
  await screen.findByRole("region", { name: "Conversation" });
  return { ...app, source };
}
async function openScheduled(id = missionId, source?: Source) {
  chooseTab(id, "scheduled");
  return open(id, source);
}
const remove = (source: Source, name: string) =>
  act(async () => {
    const store = source.schedules!;
    const found = [...store.snapshot().rows.values()].find(
      ({ id }) => store.known(id)?.name === name,
    )!;
    await store.write(found, "schedules.delete", { id: found.id });
  });
const make = (source: Source, fields: Parameters<typeof schedule>[1]) =>
  act(() => schedule(source, fields));

async function withoutSample(source: Source) {
  const store = source.schedules!;
  const [first] = store.snapshot().rows.values();
  await store.write(first, "schedules.delete", { id: first!.id });
}

describe("the tab", () => {
  test("comes with the first automation, between Rules and Decisions", async () => {
    const source = twoProjects();
    await withoutSample(source);
    await open(missionId, source);
    await screen.findByText("14 of 19 done");
    expect(tabs()).toEqual(["Threads", "Rules", "Decisions"]);
    await make(source, { createdBy: madeBy("mine"), target: continues("mine") });
    expect(tabs()).toEqual(["Threads", "Rules", "Decisions"]);
    await make(source, { createdBy: madeBy("chat"), target: continues("chat") });
    await waitFor(() => expect(tabs()).toEqual(["Threads", "Rules", "Scheduled", "Decisions"]));
    expect(isChosen("Threads, 2 for you")).toBe(true);
    expect(screen.queryByRole("button", { name: "Open a tab" })).toBeNull();
  });

  test("opened from the plus has an X that leads to Threads", async () => {
    const { user } = await open(gardenId);
    await user.click(button("Open a tab"));
    await user.click(await screen.findByRole("menuitem", { name: "Scheduled" }));
    expect(isChosen("Scheduled")).toBe(true);
    await user.click(tab("Rules"));
    expect(tabs()).toContain("Scheduled");
    await user.click(button("Close Scheduled"));
    expect(tabs()).toEqual(["Threads", "Rules"]);
    await user.click(button("Open a tab"));
    await user.click(await screen.findByRole("menuitem", { name: "Scheduled" }));
    await user.click(button("Close Scheduled"));
    expect(isChosen("Threads")).toBe(true);
  });

  test("stays while it is chosen after the last one was deleted, and goes with another tab", async () => {
    const { user, source } = await open();
    await user.click(await inPane().findByRole("tab", { name: "Scheduled" }));
    expect(screen.queryByRole("button", { name: "Close Scheduled" })).toBeNull();
    await remove(source, daily);
    expect(isChosen("Scheduled")).toBe(true);
    expect(button("Close Scheduled")).toBeTruthy();
    expect(inPane().getByText(/^Ask the coordinator for work/)).toBeTruthy();
    await user.click(tab("Rules"));
    expect(tabs()).toEqual(["Threads", "Rules", "Decisions"]);
  });

  test("is still chosen when the app starts with it, also without any", async () => {
    await openScheduled(gardenId);
    expect(isChosen("Scheduled")).toBe(true);
    expect(await inPane().findByText(/^Ask the coordinator for work/)).toBeTruthy();
    expect(isChosen("Scheduled")).toBe(true);
    cleanup();
    resetProjectPanes();
    await openScheduled(missionId);
    expect(await screen.findByRole("list", { name: "Scheduled work" })).toBeTruthy();
    expect(isChosen("Scheduled")).toBe(true);
  });
});

describe("a row", () => {
  test("says when it runs, what came of it and where it writes, as the Automations page does", async () => {
    const now = Date.now();
    const source = twoProjects();
    await withoutSample(source);
    const make = (name: string, fields: Parameters<typeof schedule>[1]) =>
      schedule(source, { name, createdBy: madeBy("chat"), ...fields });
    const sent = await make("Sent", { trigger: mondays, nextDueAt: now + 20 * minute });
    const failed = await make("Failed", { target: continues("laptop"), nextDueAt: now + 2 * day });
    const missed = await make("Missed", { target: newSessionIn("p1"), nextDueAt: now + 3 * day });
    const works = await make("Works", { nextDueAt: now + 4 * day });
    const paused = await make("Paused", { enabled: false });
    changeRow(source, sent, { lastRun: { outcome: "sent", at: now - 6 * day } });
    changeRow(source, failed, { lastRun: { outcome: "failed", at: now - day } });
    changeRow(source, missed, { lastRun: { outcome: "missed", at: now - day } });
    changeRow(source, works, { lastRun: { outcome: "starting", at: now } });
    changeRow(source, paused, { lastRun: { outcome: "no-work", at: now - day } });
    await openScheduled(missionId, source);
    await waitFor(() => expect(names()).toHaveLength(5));
    expect(names().map((name) => name.split(", ")[0])).toEqual([
      "Sent",
      "Failed",
      "Missed",
      "Works",
      "Paused",
    ]);
    expect(within(row("Sent")).getByText("in 20 min")).toBeTruthy();
    expect(within(row("Sent")).getByText("Mondays at 09:00")).toBeTruthy();
    expect(within(row("Sent")).getByText(/^Sent 6d ago$/)).toBeTruthy();
    expect(within(row("Failed")).getByText("Laptop between two networks")).toBeTruthy();
    expect(within(row("Failed")).getByText("Last run failed")).toBeTruthy();
    expect(within(row("Missed")).getByText("New session")).toBeTruthy();
    expect(within(row("Works")).getByText("Starting")).toBeTruthy();
    expect(within(row("Paused")).getByText("Off")).toBeTruthy();
    expect(names()[1]).toContain(", Laptop between two networks, Mondays at 09:00, next ");

    const looks = (rows: Pick<ReturnType<typeof within>, "getByRole">) =>
      ["Sent", "Failed", "Missed", "Works", "Paused"].map((name) => {
        const row = rows.getByRole("button", { name: new RegExp(`^${name}, `) });
        const ends = [...row.querySelectorAll(":scope > span > span > span:last-child")];
        return [row.dataset.tone, row.querySelector("svg"), ...ends].map((one) =>
          one instanceof Element ? one.outerHTML : one,
        );
      });
    const inPlace = looks(list());
    act(() => showView({ kind: "schedules", machine: "local" }));
    const page = await screen.findByRole("list", { name: "Automations (5)" });
    expect(inPlace).toEqual(looks(within(page)));
  });

  test("changes without a reload, moves when it is switched off and keeps the focus", async () => {
    const { source } = await openScheduled();
    const id = await make(source, { name: "Later", nextDueAt: Date.now() + day });
    await waitFor(() => expect(names()).toHaveLength(2));
    act(() => row(daily).focus());
    const store = source.schedules!;
    const first = [...store.snapshot().rows.values()].find((one) => one.id !== id)!;
    await act(async () => {
      await store.write(first, "schedules.update", { id: first.id, enabled: false });
    });
    await waitFor(() => expect(names()[1]).toContain(`${daily}, Every 30 minutes, off`));
    expect(document.activeElement).toBe(row(daily));
    await act(async () => {
      const now = store.snapshot().rows.get(first.id)!;
      await store.write(now, "schedules.update", { id: first.id, name: "Another name" });
    });
    expect(await screen.findByRole("button", { name: /^Another name, / })).toBeTruthy();
  });

  test("of each project stands only there", async () => {
    const source = twoProjects();
    await schedule(source, { name: "Water", target: continues("garden") });
    await schedule(source, { name: "Mine", target: continues("mine") });
    await openScheduled(missionId, source);
    await waitFor(() => expect(names()).toEqual([expect.stringMatching(/^Daily project check/)]));
    go(gardenId);
    await act(async () => (await inPane().findByRole("tab", { name: "Scheduled" })).click());
    expect(names()).toEqual([expect.stringMatching(/^Water, Mondays/)]);
  });

  test("opens the automation, and Back shows the tab again", async () => {
    const { user, source } = await openScheduled();
    const later = await make(source, { name: "Later", nextDueAt: Date.now() + day });
    await waitFor(() => expect(names()).toHaveLength(2));
    await user.click(row("Later"));
    const page = { kind: "schedules", machine: "local", id: later };
    expect(currentView(getHistory())).toEqual(page);
    expect(await screen.findByRole("heading", { name: "Later" })).toBeTruthy();
    act(() => goBack());
    expect(isChosen("Scheduled")).toBe(true);
    expect(row("Later").tabIndex).toBe(0);
    expect(row(daily).tabIndex).toBe(-1);
    act(() => row("Later").focus());
    await user.keyboard("{Enter}");
    expect(currentView(getHistory())).toEqual(page);
  });

  test("comes back at the same place", async () => {
    const { user } = await openScheduled();
    await screen.findByRole("list", { name: "Scheduled work" });
    const scroller = () => {
      let at: HTMLElement = row(daily);
      while (!at.className.includes("overflow-y-auto")) at = at.parentElement!;
      return at;
    };
    scroller().scrollTop = 120;
    act(() => void scroller().dispatchEvent(new Event("scroll")));
    await user.click(row(daily));
    act(() => goBack());
    expect(scroller().scrollTop).toBe(120);
  });

  test("is reached with one Tab and the arrow keys, and Delete and r do nothing", async () => {
    const { user, source } = await openScheduled();
    for (const name of ["B", "C"])
      await make(source, { name, nextDueAt: Date.now() + (name === "B" ? 1 : 2) * day });
    await waitFor(() => expect(names()).toHaveLength(3));
    const write = vi.spyOn(source.schedules!, "write");
    act(() => tab("Scheduled").focus());
    await user.tab();
    while (!document.activeElement?.hasAttribute("data-row")) await user.tab();
    const at = () => document.activeElement?.getAttribute("aria-label")?.split(",")[0];
    const presses = [
      [daily, ""],
      ["B", "{ArrowDown}"],
      ["C", "{End}"],
      ["B", "{ArrowUp}"],
      [daily, "{Home}"],
    ] as const;
    for (const [name, key] of presses) {
      if (key) await user.keyboard(key);
      expect(at()).toBe(name);
    }
    await user.keyboard("{Delete}r");
    await user.pointer({ target: row(daily), keys: "[MouseRight]" });
    expect(write).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
    await user.tab();
    expect(document.activeElement?.hasAttribute("data-row")).toBe(false);
  });
});

const isAway: ConnectionStatus = {
  source: "server",
  state: { state: "connecting", machine: "local", socket: "demo" },
  machine: null,
  live: false,
  tooOld: false,
};
const never = new Promise<never>(() => {});

describe("without anything to list", () => {
  const askButton = () => screen.queryByRole("button", { name: "Ask for scheduled work" });

  test("it is loading until all were read", async () => {
    const source = twoProjects();
    vi.spyOn(source.schedules!, "detail").mockReturnValue(never);
    await openScheduled(gardenId, source);
    expect(await inPane().findByText("Loading…")).toBeTruthy();
    expect(button("Close Scheduled")).toBeTruthy();
    expect(askButton()).toBeNull();
  });

  test("the project itself is read first", async () => {
    const source = twoProjects();
    vi.spyOn(source.missions!, "known").mockReturnValue(undefined);
    const detail = vi.spyOn(source.schedules!, "detail");
    await openScheduled(gardenId, source);
    expect(inPane().getByText("Loading…")).toBeTruthy();
    expect(detail).not.toHaveBeenCalled();
  });

  test("says when some could not be read, and reads them again", async () => {
    const source = twoProjects();
    const read = vi.spyOn(source.schedules!, "detail").mockRejectedValue(new Error("No reply"));
    const { user } = await openScheduled(gardenId, source);
    expect(await inPane().findByText("Some automations could not be read.")).toBeTruthy();
    expect(askButton()).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    read.mockRestore();
    await user.click(button("Try again"));
    expect(document.activeElement?.getAttribute("role")).toBe("tabpanel");
    expect(await inPane().findByText(/^Ask the coordinator for work/)).toBeTruthy();
    expect(inPane().queryByText("Some automations could not be read.")).toBeNull();
  });

  test("the rows that were read stand above that line", async () => {
    const source = twoProjects();
    const bad = await schedule(source, { name: "Bad" });
    changeRow(source, bad, { updatedAt: Date.now() + day });
    const store = source.schedules!;
    const { detail } = store;
    vi.spyOn(store, "detail").mockImplementation((row, signal) =>
      row.id === bad ? Promise.reject(new Error("No reply")) : detail(row, signal),
    );
    await openScheduled(missionId, source);
    expect(await inPane().findByText("Some automations could not be read.")).toBeTruthy();
    expect(names()).toEqual([expect.stringMatching(/^Daily project check/)]);
  });

  test("a lost connection keeps the rows, and without any says so", async () => {
    const source = twoProjects();
    await openScheduled(missionId, source);
    await screen.findByRole("list", { name: "Scheduled work" });
    act(() => source.schedules!.sync(isAway));
    expect(names()).toHaveLength(1);
    chooseTab(gardenId, "scheduled");
    go(gardenId);
    expect(await inPane().findByText("Disconnected.")).toBeTruthy();
    act(() => source.schedules!.sync({ source: "sample" }));
    expect(await inPane().findByText(/^Ask the coordinator for work/)).toBeTruthy();
  });

  test("a server that is too old says so, and the tab does not come by itself", async () => {
    const source = twoProjects();
    const state = connectedState(2);
    source.schedules!.sync({ source: "server", state, machine: null, live: true, tooOld: false });
    const { user } = await open(missionId, source);
    await screen.findByText("14 of 19 done");
    expect(tabs()).toEqual(["Threads", "Rules", "Decisions"]);
    await user.click(button("Open a tab"));
    await user.click(await screen.findByRole("menuitem", { name: "Scheduled" }));
    expect(
      inPane().getByText("The server on this connection is too old for automations."),
    ).toBeTruthy();
  });

  test("the button begins a message after the draft, and sends nothing", async () => {
    const { user, source } = await openScheduled(gardenId);
    const send = vi.spyOn(source, "send");
    await user.type(message(), "Hello");
    await user.click(await screen.findByRole("button", { name: "Ask for scheduled work" }));
    await vi.waitFor(() => expect(document.activeElement).toBe(message()));
    const text = "Hello\n\nDo this on a schedule: ";
    expect(message().value).toBe(text);
    expect(message().selectionStart).toBe(text.length);
    expect(send).not.toHaveBeenCalled();
  });

  test("an archived project says that nothing was scheduled, without the button", async () => {
    const { source } = await openScheduled(gardenId);
    expect(await screen.findByRole("button", { name: "Ask for scheduled work" })).toBeTruthy();
    await act(async () => {
      await source.missions!.call("missions.archive", { id: gardenId, archived: true });
    });
    expect(await inPane().findByText("Nothing was scheduled in this project.")).toBeTruthy();
    expect(askButton()).toBeNull();
  });
});

describe("reading", () => {
  test("nothing is read while the pane is closed, and nothing twice", async () => {
    const source = twoProjects();
    await schedule(source, { name: "Mine", target: continues("mine") });
    const read = vi.spyOn(source.schedules!, "detail");
    localStorage.setItem(
      "whaleshark.project-panes",
      JSON.stringify({ [`local/${missionId}`]: { open: false } }),
    );
    const { user } = await open(missionId, source);
    await screen.findByText(/^Joining works now/);
    expect(read).not.toHaveBeenCalled();
    await user.click(button(/^Project pane/));
    expect(await inPane().findByRole("tab", { name: "Scheduled" })).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(1);
    go(gardenId);
    go(missionId);
    await user.click(button(/^Project pane/));
    await user.click(button(/^Project pane/));
    expect(read).toHaveBeenCalledTimes(1);
  });

  test("an automation of somebody else does not draw the threads again", async () => {
    const source = twoProjects();
    await open(missionId, source);
    await inPane().findByRole("tab", { name: "Scheduled" });
    const drawn = vi.mocked(useThreads);
    expect(drawn).toHaveBeenCalled();
    drawn.mockClear();
    const id = await make(source, { name: "Mine", target: continues("mine") });
    act(() => changeRow(source, id, { lastRun: { outcome: "sent", at: 5 } }));
    await act(async () => {
      const row = source.schedules!.snapshot().rows.get(id)!;
      await source.schedules!.write(row, "schedules.runNow", { id });
    });
    expect(drawn).not.toHaveBeenCalled();
  });
});
