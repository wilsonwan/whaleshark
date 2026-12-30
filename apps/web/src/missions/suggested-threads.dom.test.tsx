import {
  missionLimits,
  missionsFeature,
  missionSuggestionsFeature,
  missionThreadEditsFeature,
  type MissionThread,
} from "@whaleshark/protocol";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { settleTime } from "../requests";
import { MissionError, openSessionAt } from "../sessions";
import { currentView, getHistory, goBack, renderApp, setWindowSize, showView } from "../test/app";
import { letCardsSettle } from "../test/cards";
import { useFastClock } from "../test/fast-clock";
import { friends, missionId } from "../test/missions";
import { held, interceptHistory } from "../test/project-threads";
import { connectedState } from "../test/server";
import { createMockSource, type ItemDraft, minute } from "../test/sessions";
import { pageSize } from "../test/timeline";
import { roomWait } from "./start-suggested";
import { SuggestedSign } from "./SuggestedSign";

vi.mock("./SuggestedSign", { spy: true });

beforeEach(useFastClock);

const idOf = (name: string) => name.padEnd(22, "_");
const list = { kind: "mission", machine: "local", id: missionId } as const;
const threadPlace = (name: string) => ({ ...list, thread: idOf(name) });
const view = () => currentView(getHistory());
const turn = { model: null, effort: null };

let count = 0;
type Draft = ItemDraft & { id: string };
const draft = (fields: object) =>
  ({ id: `x${++count}`, time: Date.now() - 30 * minute, ...fields }) as Draft;
const asks = (text: string) => draft({ kind: "user", text, turn });
const says = (text: string, fields: object = {}) =>
  draft({ kind: "agent", author: "Sample agent", model: null, text, streaming: false, ...fields });
const card = (id: string, ...names: string[]) =>
  draft({
    id,
    kind: "threads",
    act: "suggested",
    threads: names.map((name) => ({
      id: idOf(name),
      session: null,
      title: `Do ${name}`,
      about: `Why ${name}`,
    })),
  });

/** The sample project with these suggestions in its plan and in the directory. */
function sourceWith(
  names: readonly string[],
  chat: readonly Draft[],
  change: (sample: ReturnType<typeof friends>) => void = () => {},
) {
  const all = friends();
  const { sample, mission } = all;
  mission.parts!.push(
    ...names.map((name) => ({
      id: idOf(name),
      title: `Do ${name}`,
      detail: `The whole task of ${name}`,
      state: "next",
      note: "",
      session: null,
      pullRequests: [],
      updatedAt: Date.now(),
    })),
  );
  mission.named = Object.fromEntries(
    names.map((name) => [idOf(name), { about: `Why ${name}`, suggestion: { card: "s1" } }]),
  );
  change(all);
  const source = createMockSource(
    { ...sample, timelines: { ...sample.timelines, chat: [...chat] } },
    { missions: [mission] },
  );
  return source;
}
type Source = ReturnType<typeof createMockSource>;

const three = () =>
  sourceWith(["a", "b", "c"], [asks("Go"), says("I could:"), card("s1", "a", "b", "c")]);

const conversation = () => document.querySelector<HTMLElement>('[data-conversation="chat"]')!;
const cardOf = (id = "s1") => document.querySelector<HTMLElement>(`[data-suggested-card="${id}"]`)!;
const row = (name: string, id = "s1") =>
  cardOf(id).querySelector<HTMLElement>(`[data-suggested="${idOf(name)}"]`)!;
const press = (name: string) => row(name).querySelector<HTMLButtonElement>("[data-row-press]")!;
const inRow = (name: string) => within(row(name));
const standing = (name: string, id = "s1") => row(name, id)?.dataset.standing;
const standings = (id = "s1") =>
  [...cardOf(id).querySelectorAll<HTMLElement>("[data-suggested]")].map(
    (one) => `${one.dataset.suggested!.replace(/_+$/, "")} ${one.dataset.standing}`,
  );
const button = (name: string | RegExp, within_ = within(cardOf())) =>
  within_.queryByRole("button", { name });
const all = () => button(/^Start \d+ threads$/);
const box = (name: string) => inRow(name).getByRole<HTMLTextAreaElement>("textbox");
const chatBox = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const said = () =>
  [...document.querySelectorAll('[aria-live="polite"]')].map((one) => one.textContent).join("|");
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

async function open(source: Source, { settled = true } = {}) {
  const calls = vi.spyOn(source.missions!, "call");
  const app = renderApp({ source });
  act(() => showView(list));
  await waitFor(() => expect(cardOf()).toBeTruthy());
  await waitFor(() => expect(source.missions!.known(missionId)).toBeTruthy());
  if (settled) letCardsSettle();
  const callsOf = (method: string) =>
    calls.mock.calls.filter(([one]) => one === method).map(([, params]) => params);
  return { ...app, source, calls, callsOf };
}

let seq = 100_000;
/** Lets the server say something else of a thread. */
function put(source: Source, name: string, fields: Partial<MissionThread>) {
  const { seq: _, ...before } = source.missions!.snapshot().threads.get(idOf(name))!;
  act(() =>
    source.missions!.apply([
      { kind: "mission-thread", id: idOf(name), seq: ++seq, data: { ...before, ...fields } },
    ]),
  );
}
const starting = { state: "queued", suggestion: { card: "s1", starting: true } } as const;
const begun = (name: string) => ({
  state: "working",
  session: name,
  about: "",
  suggestion: undefined,
});
const failedStart = {
  state: "suggested",
  about: "Its folder is gone.",
  suggestion: { card: "s1", failed: true },
} as const;

const connect = (source: Source, features: string[] | null) =>
  act(() =>
    source.missions!.sync(
      features
        ? {
            source: "server",
            live: true,
            machine: null,
            tooOld: false,
            state: connectedState(0, "0.0.0", features),
          }
        : ({ source: "server", live: false, state: { state: "connecting" } } as never),
    ),
  );

describe("a press on a row", () => {
  test("a card can only say a thread is gone after a successful history read", async () => {
    const source = sourceWith([], [card("s1", "a")]);
    let reads = 0;
    interceptHistory(source, async () => {
      if (++reads === 1) throw new MissionError("Could not read the page.");
      return { threads: [], next: null };
    });
    await open(source);
    expect(standing("a")).toBe("unknown");
    await pass(1_000);
    expect(standing("a")).toBe("gone");
    expect(reads).toBe(2);
  });

  test("an old card finds its finished thread outside both the plan and the directory", async () => {
    const source = sourceWith(["b"], [card("s1", "a", "b", "gone")]);
    const history = held();
    const title = "Invitation links";
    const note = "The link works";
    const saved = {
      id: idOf("a"),
      mission: missionId,
      title,
      state: "resolved",
      session: null,
      deletedWithFolder: true as const,
      about: note,
      since: 2,
      createdAt: 1,
      origin: "coordinator",
      resolvedAt: null,
      resolvedBy: null,
    };
    interceptHistory(source, async () => {
      await history.wait;
      return { threads: [saved], next: null };
    });
    const { user, callsOf } = await open(source);
    expect(callsOf("missions.threads")).toEqual([{ id: missionId }]);
    expect(cardOf().textContent).not.toContain("No longer suggested");
    await act(async () => history.release());
    expect(standings()).toEqual(["a resolved", "b open", "gone gone"]);
    expect(row("a").querySelector('[data-sign="resolved"]')).toBeTruthy();
    expect(press("a").getAttribute("aria-label")).toBe(
      `Open the thread ${title}, Resolved, ${note}`,
    );
    expect(inRow("a").getAllByRole("button")).toEqual([press("a")]);
    expect(all()).toBeNull();
    await user.click(press("a"));
    expect(view()).toEqual(threadPlace("a"));
    expect(
      await screen.findByText(
        "This thread’s conversation was deleted when its folder was removed from Whaleshark.",
      ),
    ).toBeTruthy();
    expect(callsOf("missions.startThreads")).toEqual([]);
    expect(callsOf("missions.threads")).toHaveLength(1);
  });

  test.each(["active", "archived"])(
    "an older server's saved start note opens the deletion notice in an %s project",
    async (project) => {
      const source = sourceWith(["a"], [card("s1", "a")], ({ mission }) => {
        if (project === "archived") mission.mission.archivedAt = Date.now();
        const part = mission.parts!.find(({ id }) => id === idOf("a"))!;
        part.state = "working";
        part.note = "Getting started";
      });
      const { user, callsOf } = await open(source);
      expect(standing("a")).toBe("resolved");
      expect(row("a").querySelector('[data-sign="resolved"]')).toBeTruthy();
      expect(row("a").textContent).toContain("Getting started");
      await user.click(press("a"));
      expect(await screen.findByText("This thread’s conversation was deleted.")).toBeTruthy();
      expect(callsOf("missions.startThreads")).toEqual([]);
    },
  );

  test("an old suggestion with a deleted conversation opens by part and cannot start again", async () => {
    const source = sourceWith(["a", "b"], [card("s1", "a", "b")], ({ mission }) => {
      const part = mission.parts!.find(({ id }) => id === idOf("a"))!;
      part.state = "checking";
      part.note = "The order form is ready";
      mission.named = { ...mission.named, [part.id]: failedStart };
    });
    const { user, callsOf } = await open(source);
    expect(standings()).toEqual(["a resolved", "b open"]);
    expect(row("a").querySelector('[data-sign="resolved"]')).toBeTruthy();
    expect(row("a").textContent).toContain("The order form is ready");
    expect(press("a").getAttribute("aria-label")).toBe(
      "Open the thread Do a, Resolved, The order form is ready",
    );
    expect(
      inRow("a").queryByRole("button", { name: /Start|Try again|Read the task|Put away/ }),
    ).toBeNull();
    expect(all()).toBeNull();
    await user.click(press("a"));
    expect(view()).toEqual(threadPlace("a"));
    expect(await screen.findByText("This thread’s conversation was deleted.")).toBeTruthy();
    expect(callsOf("missions.startThreads")).toEqual([]);
  });

  test("starts the thread, and opens it once it has its session", async () => {
    const { user, source, callsOf } = await open(three());
    expect(press("a").getAttribute("aria-label")).toBe("Start the thread Do a");
    expect(row("a").textContent).toContain("Why a");
    await user.click(press("a"));
    await user.click(press("a"));
    expect(callsOf("missions.startThreads")).toEqual([{ id: missionId, threads: [idOf("a")] }]);
    expect(standings()).toEqual(["a starting", "b open", "c open"]);
    expect(press("a").getAttribute("aria-label")).toBe("Do a, Starting");
    expect(press("a").getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(press("a"));
    expect(all()!.textContent).toBe("Start 2 threads");

    put(source, "a", starting);
    await pass(roomWait * 5);
    expect(standing("a")).toBe("starting");
    expect(view()).toEqual(list);

    put(source, "a", begun("a"));
    expect(press("a").getAttribute("aria-label")).toBe("Open the thread Do a, Started");
    expect(view()).toEqual(threadPlace("a"));
    await screen.findByRole("button", { name: "Back to the threads" });
    expect(document.activeElement).toBe(press("a"));
    expect(said()).toContain("Started the thread Do a");
  });

  test("opens a thread that has started, also from another device", async () => {
    const { user, source, callsOf } = await open(three());
    put(source, "b", starting);
    expect(standing("b")).toBe("starting");
    put(source, "b", begun("b"));
    expect(standing("b")).toBe("started");
    expect(view()).toEqual(list);
    await user.click(press("b"));
    expect(view()).toEqual(threadPlace("b"));
    expect(callsOf("missions.startThreads")).toEqual([]);
    put(source, "b", { state: "archived" });
    expect(standing("b")).toBe("started");
  });

  test("opens one that the coordinator started on another computer, which its line names", async () => {
    const { user, source } = await open(three());
    const on = { computer: "3f1c2a90-7b64-4d15-9e02-5a8b6c7d1e2f", name: "Desk", session: "b" };
    put(source, "b", { ...begun("b"), session: null, on });
    expect(standing("b")).toBe("started");
    expect(all()!.textContent).toBe("Start 2 threads");
    expect(press("b").getAttribute("aria-label")).toBe("Open the thread Do b, On Desk · Started");
    put(source, "b", { state: "idle", on: { ...on, unreachable: true } });
    expect(row("b").textContent).toContain("On Desk, which is away · Started");
    await user.click(press("b"));
    expect(view()).toEqual(threadPlace("b"));
    expect(await screen.findByText(/^Desk cannot be reached now/)).toBeTruthy();
  });

  const goingOn: [string, (user: Awaited<ReturnType<typeof open>>["user"]) => unknown][] = [
    [
      "left the project",
      () => {
        act(() => showView({ kind: "settings" } as never));
        act(() => showView(list));
      },
    ],
    [
      "opened and closed a thread",
      () => {
        act(() => showView(threadPlace("laptop")));
        act(() => goBack());
      },
    ],
    ["opened another tab", (user) => user.click(screen.getByRole("tab", { name: /^Context/ }))],
    ["wrote a message", (user) => user.type(chatBox(), "Also")],
    ["has a window without room for both", () => act(() => setWindowSize(600))],
  ];
  test.each(goingOn)("does not open the thread when the person %s", async (_, goOn) => {
    setWindowSize(1400);
    const { user, source } = await open(three());
    await user.click(press("a"));
    await goOn(user);
    put(source, "a", begun("a"));
    await waitFor(() => expect(standing("a")).toBe("started"));
    expect(view()).toEqual(list);
    setWindowSize(1400);
  });

  test("on two rows opens only the last", async () => {
    const { user, source } = await open(three());
    await user.click(press("a"));
    await user.click(press("b"));
    put(source, "a", begun("a"));
    expect(view()).toEqual(list);
    put(source, "b", begun("b"));
    expect(view()).toEqual(threadPlace("b"));
  });

  test("on a thread without room says so, here and in the list, and never opens it", async () => {
    const { user, source } = await open(three());
    put(source, "b", { state: "queued", suggestion: { card: "s1" } });
    expect(row("b").textContent).toContain("Starts when there is room");
    await user.click(press("a"));
    expect(standing("a")).toBe("starting");
    await pass(roomWait);
    expect(standing("a")).toBe("waiting");
    expect(said()).toContain("Do a starts when there is room");
    const working = screen.getByRole("region", { name: "Working" });
    expect(working.textContent).toContain("Do a");
    expect(working.textContent).toContain("Starts when there is room");
    put(source, "a", starting);
    put(source, "a", begun("a"));
    expect(standing("a")).toBe("started");
    expect(view()).toEqual(list);
  });

  test("that the server refuses says why at the row, which can be pressed again", async () => {
    const { user, calls } = await open(three());
    calls.mockRejectedValueOnce(new MissionError("The disk is full."));
    await user.click(press("a"));
    await waitFor(() => expect(row("a").textContent).toContain("The disk is full."));
    expect(standing("a")).toBe("open");
    expect(row("b").textContent).not.toContain("The disk is full.");
    expect(said()).toContain("The disk is full.");
    await user.click(press("a"));
    expect(row("a").textContent).not.toContain("The disk is full.");
    expect(standing("a")).toBe("starting");
  });

  test("an earlier failure disappears when the thread finished on another device", async () => {
    const { user, calls, source } = await open(three());
    calls.mockRejectedValueOnce(new MissionError("The disk is full."));
    await user.click(press("a"));
    await waitFor(() => expect(row("a").textContent).toContain("The disk is full."));
    put(source, "a", { state: "resolved", session: null, suggestion: undefined });
    expect(standing("a")).toBe("resolved");
    expect(row("a").textContent).not.toContain("The disk is full.");
  });

  test("whose start fails later shows the reason and counts for the button again", async () => {
    const { user, source } = await open(three());
    await user.click(press("a"));
    expect(all()!.textContent).toBe("Start 2 threads");
    put(source, "a", starting);
    put(source, "a", failedStart);
    expect(standing("a")).toBe("failed");
    expect(row("a").textContent).toContain("Its folder is gone.");
    expect(said()).toContain("Could not start Do a. Its folder is gone.");
    expect(all()!.textContent).toBe("Start 3 threads");
    const inList = screen.getByRole("region", { name: "Suggested" });
    expect(inList.textContent).toContain("Its folder is gone.");
    expect(inList.textContent).toContain("Why b");
    await user.click(press("a"));
    expect(standing("a")).toBe("starting");
  });

  test("with the pointer counts only once the card stood still", async () => {
    const { user, source, callsOf } = await open(three(), { settled: false });
    await user.click(press("a"));
    expect(standing("a")).toBe("open");
    await pass(settleTime);
    await user.click(press("a"));
    expect(standing("a")).toBe("starting");
    act(() => void source.write("chat", asks("Go on")));
    act(() => press("b").focus());
    await user.keyboard("{Enter}");
    expect(callsOf("missions.startThreads")).toHaveLength(2);
  });
});

describe("the button for all", () => {
  test("starts what can be started with one call, in order, and opens nothing", async () => {
    const { user, source, callsOf } = await open(three());
    await user.click(inRow("b").getByRole("button", { name: "Put away" }));
    await waitFor(() => expect(all()!.textContent).toBe("Start 2 threads"));
    await user.click(all()!);
    expect(callsOf("missions.startThreads")).toEqual([
      { id: missionId, threads: [idOf("a"), idOf("c")] },
    ]);
    expect(standings()).toEqual(["a starting", "b put-away", "c starting"]);
    expect(all()).toBeNull();
    expect(document.activeElement).toBe(press("a"));
    put(source, "a", begun("a"));
    expect(said()).not.toContain("Started");
    put(source, "c", begun("c"));
    expect(said()).toContain("Started 2 threads");
    expect(view()).toEqual(list);
  });

  test("is not there for one suggestion, and goes when one is left", async () => {
    const { source } = await open(three());
    put(source, "a", begun("a"));
    expect(all()!.textContent).toBe("Start 2 threads");
    put(source, "b", begun("b"));
    expect(all()).toBeNull();
    act(() => void source.write("chat", card("s2", "c")));
    await waitFor(() => expect(cardOf("s2")).toBeTruthy());
    expect(within(cardOf("s2")).queryByRole("button", { name: /threads$/ })).toBeNull();
  });

  test("says once beside itself what the server refused", async () => {
    const { user, calls } = await open(three());
    calls.mockRejectedValueOnce(new MissionError("The disk is full."));
    await user.click(all()!);
    await waitFor(() => expect(all()).toBeTruthy());
    expect(cardOf().textContent!.split("The disk is full.")).toHaveLength(2);
    expect(row("a").textContent).not.toContain("The disk is full.");
    expect(standings()).toEqual(["a open", "b open", "c open"]);
  });
});

describe("putting away", () => {
  test("keeps the row, and brings it back with one press", async () => {
    const { user, callsOf } = await open(three());
    act(() => press("a").focus());
    await user.tab();
    await user.tab();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Put away");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(standing("a")).toBe("put-away"));
    expect(row("a").textContent).toContain("Put away");
    expect(all()!.textContent).toBe("Start 2 threads");
    const back = inRow("a").getByRole("button", { name: "Bring back" });
    expect(document.activeElement).toBe(back);
    expect(said()).toContain("Put away Do a");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(standing("a")).toBe("open"));
    expect(document.activeElement).toBe(press("a"));
    expect(callsOf("missions.changeThread")).toEqual([
      { id: missionId, thread: idOf("a"), dismissed: true },
      { id: missionId, thread: idOf("a"), dismissed: false },
    ]);
    expect(callsOf("missions.threads")).toEqual([]);
  });

  test("takes a thread out of the line", async () => {
    const { user, source, callsOf } = await open(three());
    put(source, "a", { state: "queued", suggestion: { card: "s1" } });
    expect(inRow("a").queryByRole("button", { name: "Read the task" })).toBeNull();
    await user.click(inRow("a").getByRole("button", { name: "Put away" }));
    expect(callsOf("missions.changeThread")).toHaveLength(1);
  });
});

describe("the task", () => {
  const read = async (app: Awaited<ReturnType<typeof open>>, name = "a") => {
    await app.user.click(inRow(name).getByRole("button", { name: "Read the task" }));
    return box(name);
  };
  const change = (name: string, value: string) =>
    fireEvent.change(box(name), { target: { value } });

  test("is read in place, and follows what is changed elsewhere", async () => {
    const app = await open(three());
    expect((await read(app)).value).toBe("The whole task of a");
    await read(app, "b");
    expect(box("a")).toBeTruthy();
    expect(button("Save")).toBeNull();
    await act(async () => {
      await app.source.missions!.call("missions.changeTask", {
        id: missionId,
        thread: idOf("a"),
        task: "From elsewhere",
      });
    });
    await waitFor(() => expect(box("a").value).toBe("From elsewhere"));
    await app.user.click(inRow("a").getByRole("button", { name: "Read the task" }));
    expect(inRow("a").queryByRole("textbox")).toBeNull();
  });

  test("is saved, and what is not saved stays in the window", async () => {
    const app = await open(three());
    const { user, callsOf } = app;
    await read(app);
    change("a", "Mine");
    await user.click(button("Undo changes")!);
    expect(box("a").value).toBe("The whole task of a");
    expect(document.activeElement).toBe(box("a"));
    change("a", "Mine");
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(press("a"));
    expect(row("a").textContent).toContain("Changed, not saved");
    act(() => showView({ kind: "settings" } as never));
    act(() => showView(list));
    await waitFor(() => expect(row("a").textContent).toContain("Changed, not saved"));
    letCardsSettle();
    await read(app);
    expect(box("a").value).toBe("Mine");
    await user.click(button("Save")!);
    await waitFor(() => expect(button("Save")).toBeNull());
    expect(box("a").value).toBe("Mine");
    expect(callsOf("missions.changeTask")).toEqual([
      { id: missionId, thread: idOf("a"), task: "Mine", ifUnchanged: "The whole task of a" },
    ]);
    expect(callsOf("missions.startThreads")).toEqual([]);
  });

  test.each([
    ["   ", "Write what the thread should do."],
    ["x".repeat(missionLimits.detail + 1), /1 character too long/],
  ])("cannot be empty or too long", async (text, why) => {
    const app = await open(three());
    await read(app);
    change("a", text);
    expect(inRow("a").getByText(why)).toBeTruthy();
    for (const name of ["Start", "Save"])
      expect(inRow("a").getByRole("button", { name }).getAttribute("aria-disabled")).toBe("true");
    await app.user.click(inRow("a").getByRole("button", { name: "Read the task" }));
    await app.user.click(press("a"));
    await waitFor(() => expect(inRow("a").getByText(why)).toBeTruthy());
    expect(standing("a")).toBe("open");
    expect(app.callsOf("missions.startThreads")).toEqual([]);
  });

  const ways: [string, (app: Awaited<ReturnType<typeof open>>) => Promise<unknown>][] = [
    ["Start", ({ user }) => user.click(inRow("a").getByRole("button", { name: "Start" }))],
    ["Ctrl+Enter", ({ user }) => user.type(box("a"), "{Control>}{Enter}{/Control}")],
    ["Cmd+Enter", ({ user }) => user.type(box("a"), "{Meta>}{Enter}{/Meta}")],
    [
      "the closed row",
      async ({ user }) => {
        await user.type(box("a"), "{Escape}");
        await user.click(press("a"));
      },
    ],
    ["the button for all", ({ user }) => user.click(all()!)],
  ];
  test.each(ways)("is saved before a start with %s", async (_, start) => {
    const app = await open(three());
    await read(app);
    change("a", "Mine");
    await start(app);
    await waitFor(() => expect(app.callsOf("missions.startThreads")).toHaveLength(1));
    const made = app.calls.mock.calls
      .map(([method]) => method)
      .filter((method) => method !== "missions.get");
    expect(made).toEqual(["missions.changeTask", "missions.startThreads"]);
    expect(standing("a")).toBe("starting");
    expect(inRow("a").queryByRole("textbox")).toBeNull();
  });

  test("that was changed elsewhere starts nothing until the person chose one", async () => {
    const app = await open(three());
    const { user, source, callsOf } = app;
    await read(app);
    change("a", "Mine");
    await act(async () => {
      await source.missions!.call("missions.changeTask", {
        id: missionId,
        thread: idOf("a"),
        task: "Theirs",
      });
    });
    expect(box("a").value).toBe("Mine");
    await user.click(all()!);
    await waitFor(() => expect(row("a").textContent).toContain("The task was changed elsewhere."));
    expect(callsOf("missions.startThreads")).toEqual([
      { id: missionId, threads: [idOf("b"), idOf("c")] },
    ]);
    expect(standing("a")).toBe("open");
    await user.click(button("Keep mine")!);
    await waitFor(() => expect(button("Keep mine")).toBeNull());
    expect(callsOf("missions.changeTask").at(-1)).toEqual({
      id: missionId,
      thread: idOf("a"),
      task: "Mine",
    });
    expect(box("a").value).toBe("Mine");
    expect(callsOf("missions.startThreads")).toHaveLength(1);
  });

  test("of the other one drops the own words", async () => {
    const app = await open(three());
    await read(app);
    change("a", "Mine");
    await act(async () => {
      await app.source.missions!.call("missions.changeTask", {
        id: missionId,
        thread: idOf("a"),
        task: "Theirs",
      });
    });
    await app.user.click(button("Save")!);
    await app.user.click(await waitFor(() => button("Take the other one")!));
    expect(box("a").value).toBe("Theirs");
    expect(document.activeElement).toBe(box("a"));
    expect(app.callsOf("missions.startThreads")).toEqual([]);
  });

  test("stays open and as it is when the card moves below a sentence", async () => {
    const source = sourceWith(["a", "b"], [asks("Go"), card("s1", "a", "b")]);
    const app = await open(source);
    const field = await read(app);
    change("a", "Half a thought");
    act(() => {
      field.focus();
      field.setSelectionRange(4, 4);
    });
    const alone = cardOf().closest("[data-seq]");
    act(() => void source.write("chat", says("Here is what I could do.")));
    await waitFor(() => expect(cardOf().closest("[data-seq]")).not.toBe(alone));
    expect(cardOf().closest("article")!.textContent).toContain("Here is what I could do.");
    expect(box("a")).toBe(field);
    expect([field.value, field.selectionStart]).toEqual(["Half a thought", 4]);
    expect(document.activeElement).toBe(field);
  });
});

describe("a newer card", () => {
  test("takes the rows that it names, and gives them back when it is gone", async () => {
    const { source } = await open(three());
    put(source, "a", begun("a"));
    act(() => void source.write("chat", card("s2", "b", "c")));
    await waitFor(() => expect(cardOf("s2")).toBeTruthy());
    expect(standings()).toEqual(["a started"]);
    expect(cardOf().textContent).toContain("Replaced by a newer card below.");
    expect(standings("s2")).toEqual(["b open", "c open"]);
  });

  test("that is not on the page is known by what the server says of the thread", async () => {
    const steps = Array.from({ length: pageSize * 2 }, (_, index) => asks(`Question ${index}`));
    const source = sourceWith(
      ["a", "b"],
      [asks("Go"), card("s1", "a", "b"), ...steps, card("s2", "a")],
      ({ mission }) => {
        mission.named![idOf("a")]!.suggestion = { card: "s2" };
      },
    );
    renderApp({ source });
    act(() => showView(list));
    await waitFor(() => expect(cardOf("s2")).toBeTruthy());
    const chat = source.getState()!.sessions.find(({ id }) => id === "chat")!;
    act(() => openSessionAt(source, chat, 2));
    await waitFor(() => expect(cardOf()).toBeTruthy());
    expect(standings()).toEqual(["b open"]);
    expect(cardOf().textContent).toContain("The others are in a newer card below.");
  });
});

describe("a card that is only to read", () => {
  const offers = () =>
    ["Read the task", "Put away", "Bring back"].filter(
      (name) => within(cardOf()).queryAllByRole("button", { name }).length,
    );

  test("in an archived project it leads only to what has started", async () => {
    const source = sourceWith(["a", "b"], [asks("Go"), card("s1", "a", "b")], ({ mission }) => {
      mission.mission.archivedAt = Date.now();
      mission.parts!.find(({ id }) => id === idOf("a"))!.session = "laptop";
    });
    const { user } = await open(source);
    await waitFor(() => expect(standings()).toEqual(["a started", "b open"]));
    expect(press("b")).toBeNull();
    expect(all()).toBeNull();
    expect(offers()).toEqual([]);
    await user.click(press("a"));
    expect(view()).toEqual(threadPlace("a"));
  });

  test("a server without suggestions has nothing to press, also while it is away", async () => {
    const { source } = await open(three());
    connect(source, [missionsFeature, missionThreadEditsFeature]);
    expect(press("a")).toBeNull();
    expect(all()).toBeNull();
    expect(offers()).toEqual([]);
    connect(source, null);
    expect(press("a")).toBeNull();
  });

  test("outside the chat of a project it leads to what has started", async () => {
    const source = sourceWith(["a", "b"], [asks("Go")], ({ sample }) => {
      (sample.timelines as Record<string, Draft[]>).mine = [asks("Go"), card("s1", "a", "b")];
    });
    const { user } = renderApp({ source });
    act(() => showView({ kind: "session", id: "mine" }));
    await waitFor(() => expect(cardOf()).toBeTruthy());
    put(source, "a", begun("a"));
    letCardsSettle();
    expect(press("b")).toBeNull();
    expect(all()).toBeNull();
    await user.click(press("a"));
    expect(view()).toEqual(threadPlace("a"));
  });
});

test("a server that cannot change threads puts nothing away", async () => {
  const { source } = await open(three());
  put(source, "b", { state: "archived" });
  connect(source, [missionsFeature, missionSuggestionsFeature]);
  expect(button("Put away")).toBeNull();
  expect(button("Bring back")).toBeNull();
  expect(inRow("a").getByRole("button", { name: "Read the task" })).toBeTruthy();
  expect(press("a").getAttribute("aria-disabled")).toBeNull();
});

test("a paused project says so and starts nothing", async () => {
  const source = sourceWith(["a", "b"], [asks("Go"), card("s1", "a", "b")], ({ mission }) => {
    mission.mission.pausedAt = Date.now();
  });
  const { user, callsOf } = await open(source);
  expect(cardOf().textContent).toContain("This project is paused.");
  await user.click(press("a"));
  await user.click(all()!);
  await user.click(inRow("a").getByRole("button", { name: "Put away" }));
  await user.click(inRow("a").getByRole("button", { name: "Read the task" }));
  expect(box("a").readOnly).toBe(true);
  await user.click(inRow("a").getByRole("button", { name: "Start" }));
  expect(callsOf("missions.startThreads")).toEqual([]);
  expect(callsOf("missions.changeThread")).toEqual([]);
});

test("while the computer is away the card stays, and nothing can be pressed", async () => {
  const { user, source, callsOf } = await open(three());
  put(source, "c", begun("c"));
  connect(source, null);
  expect(standings()).toEqual(["a open", "b open", "c started"]);
  for (const one of within(cardOf()).getAllByRole("button")) {
    expect(one.getAttribute("aria-disabled")).toBe("true");
    await user.click(one);
  }
  expect(callsOf("missions.startThreads")).toEqual([]);
  expect(view()).toEqual(list);
});

test("titles and lines show the characters that cannot be seen", async () => {
  const { source } = await open(three());
  put(source, "a", { title: "Two\u202e words", about: "One\u202e line" });
  expect(row("a").querySelectorAll("bdi [data-hidden-character='U+202E']")).toHaveLength(2);
});

test("a thread that changes draws its own row, and nothing else of the card", async () => {
  const { source } = await open(three());
  act(() => void source.write("chat", says("Half", { id: "live", streaming: true })));
  const signs = vi.mocked(SuggestedSign);
  signs.mockClear();
  put(source, "b", { about: "Another line" });
  expect(signs.mock.calls).toHaveLength(1);
  signs.mockClear();
  act(() => void source.write("chat", says("Half a sentence", { id: "live", streaming: true })));
  await waitFor(() => expect(conversation().textContent).toContain("Half a sentence"));
  expect(signs).not.toHaveBeenCalled();
});

test("a new card draws only the card again that loses rows to it", async () => {
  const { source } = await open(
    sourceWith(
      ["a", "b", "c", "d"],
      [asks("Go"), says("One."), card("s0", "c"), asks("More"), says("Two."), card("s1", "a", "b")],
    ),
  );
  const signs = vi.mocked(SuggestedSign);
  signs.mockClear();
  act(() => void source.write("chat", card("s2", "b", "d")));
  await waitFor(() => expect(cardOf("s2")).toBeTruthy());
  const drawn = 2;
  const kept = 1;
  expect(signs.mock.calls).toHaveLength(drawn + kept);
});
