import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { writeSavedSetting } from "../saved-settings";
import { openSessionAt, type Session } from "../sessions";
import { renderApp, showView } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { friends, friendsSource, missionId } from "../test/missions";
import { createMockSource, type ItemDraft, minute, olderPageDelay } from "../test/sessions";
import { pageSize } from "../test/timeline";

beforeEach(useFastClock);
afterEach(() => vi.restoreAllMocks());

const storageKey = "whaleshark.project-chat";
const idOf = (name: string) => name.padEnd(22, "_");
const project = { kind: "mission", machine: "local", id: missionId } as const;
const turn = { model: null, effort: null };

let count = 0;
type Draft = ItemDraft & { id: string };
const draft = (fields: object) =>
  ({ id: `x${++count}`, time: Date.now() - 5 * minute, ...fields }) as Draft;
const asks = (text: string) => draft({ kind: "user", text, turn });
const says = (text: string) =>
  draft({ kind: "agent", author: "Sample agent", model: null, text, streaming: false });
const runs = (command: string, status = "done", id?: string, output = "") =>
  draft({
    kind: "tool",
    tool: { kind: "command", command, output, outputTruncated: false, exitCode: null },
    status,
    duration: status === "running" ? null : 1,
    ...(id && { id }),
  });
const starts = (status: string, output: string) =>
  draft({
    kind: "tool",
    tool: {
      kind: "other",
      name: "mcp__whaleshark__mission_start_session",
      input: '{"title":"Laptop"}',
      output,
    },
    status,
    duration: 1,
  });
const started = () =>
  draft({
    kind: "threads",
    act: "started",
    threads: [{ id: idOf("laptop"), session: "laptop", title: "Laptop" }],
  });
const lost = "A thread could not be started.";

type Source = ReturnType<typeof createMockSource>;
function sourceWith(
  chat: readonly Draft[],
  { state = "done", others = {} }: { state?: string; others?: Record<string, Draft[]> } = {},
) {
  const { sample, mission } = friends();
  mission.parts = mission.parts!.filter(({ session: own }) => own === "laptop");
  mission.asks = [];
  const isCard = (id: string) => ["windows", "pairing"].includes(id);
  const sessions = sample.sessions
    .filter(({ id }) => !isCard(id))
    .map((row) =>
      row.id === "chat"
        ? ({
            ...row,
            state,
            ...(state === "working" && { workingSince: Date.now() - 65_000 }),
          } as Session)
        : row,
    );
  return createMockSource(
    { ...sample, sessions, timelines: { ...sample.timelines, ...others, chat: [...chat] } },
    { missions: [mission] },
  );
}

const root = (id = "chat") => document.querySelector<HTMLElement>(`[data-conversation="${id}"]`)!;
const chat = () => within(root());
const region = () => chat().getByRole("region", { name: "Conversation" });
const column = () => root().querySelector("[data-column]")!;
/** Each row of the chat in the words that stand in it, without the time of a message. */
const rows = () =>
  [...column().querySelectorAll("[data-rows] > *")].map((row) =>
    [...row.querySelectorAll("[data-quote-body], button:not([data-meta] *), p")]
      .filter(
        (part) => !part.closest("[data-meta]") && !part.parentElement!.closest("[data-quote-body]"),
      )
      .map((part) => part.textContent)
      .join(" "),
  );
const shown = () => rows().filter((words) => words !== "" && !/^(Today|\d)/.test(words));
const work = () => root().querySelectorAll("[data-work], [data-column] [data-status]").length;

async function open(source: Source) {
  const app = renderApp({ source });
  act(() => showView(project));
  await waitFor(() => expect(root()).toBeTruthy());
  await chat().findAllByText(/./);
  const choose = async () => {
    await app.user.click(screen.getByRole("button", { name: "Project menu" }));
    await app.user.click(await screen.findByRole("menuitemcheckbox", { name: "Show the steps" }));
    const isChecked = screen
      .getByRole("menuitemcheckbox", { name: "Show the steps" })
      .getAttribute("aria-checked");
    await app.user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    return isChecked;
  };
  return { ...app, choose };
}
const nextPage = () => act(() => vi.advanceTimersByTimeAsync(olderPageDelay * 2));

test("a question and a task show the messages and the lines, and nothing in between", async () => {
  const items = [
    asks("How is it?"),
    draft({ kind: "thinking", text: "Hm", streaming: false }),
    runs("git log"),
    says("All is well."),
    asks("Do it"),
    starts("failed", "No such model"),
    starts("done", "Started"),
    started(),
    says("I started it."),
  ];
  const { choose } = await open(sourceWith(items));
  await waitFor(() => expect(shown()).toHaveLength(4));
  expect(shown()).toEqual([
    "How is it?",
    "All is well.",
    "Do it",
    expect.stringMatching(/^I started it\. .*Laptop/),
  ]);
  expect(column().textContent).not.toMatch(/Ran|Thought|failed|mission_|could not/);

  expect(await choose()).toBe("true");
  expect(work()).toBeGreaterThan(0);
  expect(chat().getByRole("button", { name: /Ran a command/ })).toBeTruthy();
  expect(column().textContent).toMatch(/1 failed/);
  expect(JSON.parse(localStorage.getItem(storageKey)!)).toEqual({ steps: true });

  expect(await choose()).toBe("false");
  expect(shown()).toHaveLength(4);
});

test("what failed for good is one sentence that opens to the call", async () => {
  const items = [
    asks("Do it"),
    starts("failed", "No such model"),
    says("It did not work."),
    asks("Thanks"),
    says("Sure."),
  ];
  const { user, choose } = await open(sourceWith(items));
  await waitFor(() =>
    expect(shown()).toEqual(["Do it", "It did not work.", lost, "Thanks", "Sure."]),
  );
  const line = chat().getByRole("button", { name: lost });
  expect(line.getAttribute("aria-expanded")).toBe("false");
  expect(line.className).toContain("text-muted");
  expect(line.innerHTML).not.toMatch(/truncate|text-error/);
  expect(chat().queryByText(/No such model/)).toBeNull();
  await user.click(line);
  expect(line.getAttribute("aria-expanded")).toBe("true");
  expect(chat().getByText(/No such model/)).toBeTruthy();
  expect(column().textContent).toContain("mission_start_session");
  await user.click(line);
  expect(chat().queryByText(/No such model/)).toBeNull();

  await choose();
  expect(chat().queryByRole("button", { name: lost })).toBeNull();
});

test("a failure is told once the turn is over", async () => {
  const source = sourceWith([asks("Do it"), starts("failed", "No"), says("Hm.")], {
    state: "working",
  });
  await open(source);
  await chat().findByText("Hm.");
  expect(chat().queryByText(lost)).toBeNull();
  const row = source.getState()!.sessions.find(({ id }) => id === "chat")!;
  act(() => source.put({ sessions: [{ ...row, state: "done" } as Session] }));
  expect(await chat().findByText(lost)).toBeTruthy();
});

test("a turn that crosses midnight keeps its failure while earlier turns are folded", async () => {
  const midnight = new Date().setHours(0, 0, 0, 0);
  const yesterday = [
    asks("First task"),
    starts("failed", "First problem"),
    says("First reply."),
    asks("Second task"),
    starts("failed", "Second problem"),
  ].map((item, index) => ({ ...item, time: midnight - 120 * minute + index }));
  const { user } = await open(
    sourceWith([...yesterday, { ...says("Second reply."), time: midnight }]),
  );
  await chat().findByText("Second reply.");
  expect(chat().queryByText("First reply.")).toBeNull();
  expect(shown()).toEqual(["Second reply.", lost]);
  await user.click(chat().getByRole("button", { name: lost }));
  expect(chat().getByText("Second problem")).toBeTruthy();
  expect(chat().queryByText("First problem")).toBeNull();
  await user.click(chat().getByRole("button", { name: /Yesterday and before/ }));
  expect(chat().getAllByRole("button", { name: lost })).toHaveLength(2);
});

describe("the line of what the agent does now", () => {
  const activity = () => root().querySelector<HTMLElement>("[data-activity]")!;

  test("says only that it works and for how long, and names no step", async () => {
    const source = sourceWith([asks("Do it"), runs("pnpm build", "running", "build")], {
      state: "working",
    });
    const { choose } = await open(source);
    await waitFor(() => expect(activity().textContent).toMatch(/^Working1m/));
    expect(within(activity()).queryByRole("button")).toBeNull();
    expect(root().textContent).not.toContain("pnpm build");
    await choose();
    expect(within(activity()).getByRole("button", { name: /Running pnpm build/ })).toBeTruthy();
  });

  test("opens to a subagent, and to no step", async () => {
    const source = sourceWith(
      [
        asks("Do it"),
        runs("pnpm build", "running"),
        draft({
          kind: "subagent",
          name: "Reviewer",
          description: "Read the change",
          status: "running",
          progress: { tokens: 5, toolUses: 1, lastTool: "Read", summary: "Reads the names" },
          result: null,
          resultCut: false,
          duration: null,
          depth: null,
        }),
      ],
      { state: "working" },
    );
    const { user } = await open(source);
    const button = await waitFor(() => within(activity()).getByRole("button"));
    expect(button.textContent).toMatch(/^Working/);
    await user.click(button);
    const list = await screen.findByRole("dialog", { name: "Running in the background" });
    expect(list.textContent).toContain("Read the change");
    expect(list.textContent).not.toContain("pnpm build");
  });
});

test("a screen reader hears of a failed command only while the steps show", async () => {
  const source = sourceWith([asks("Do it")], { state: "working" });
  const { choose } = await open(source);
  const said = () =>
    [...root().querySelectorAll("[aria-live=polite]")].map((one) => one.textContent).join();
  const fail = async () => {
    act(() => void source.write("chat", runs("pnpm build", "failed")));
    await act(() => vi.advanceTimersByTimeAsync(200));
  };
  await fail();
  act(() => void source.write("chat", says("Done.")));
  await waitFor(() => expect(said()).toContain("Sample agent replied"));
  expect(said()).not.toContain("Command failed");
  await choose();
  await fail();
  expect(said()).toContain("Command failed");
  await choose();
  expect(said()).not.toContain("Command failed");
  expect(said()).toContain("Sample agent replied");
  await choose();
  expect(said()).not.toContain("Command failed");
});

test("the choice holds for every project, and another window follows", async () => {
  localStorage.setItem(storageKey, JSON.stringify({ steps: true }));
  await open(sourceWith([asks("Do it"), runs("git log"), says("Done.")]));
  const line = () => chat().queryByRole("button", { name: /Ran a command/ });
  await waitFor(() => expect(line()).toBeTruthy());
  const elsewhere = (value: string) =>
    act(() => {
      localStorage.setItem(storageKey, value);
      window.dispatchEvent(new StorageEvent("storage", { key: storageKey, newValue: value }));
    });
  elsewhere(JSON.stringify({ steps: false }));
  expect(line()).toBeNull();
  elsewhere(JSON.stringify({ steps: true }));
  expect(line()).toBeTruthy();
  elsewhere('{"steps":');
  expect(line()).toBeNull();
  elsewhere(JSON.stringify({ steps: "yes" }));
  expect(line()).toBeNull();
});

test.each([false, true])(
  "Minimal keeps failed commands and one control with project steps set to %s",
  async (steps) => {
    writeSavedSetting("reader.mode", "Minimal");
    localStorage.setItem(storageKey, JSON.stringify({ steps }));
    const { user } = await open(
      sourceWith([
        asks("Do it"),
        runs("check rows"),
        says("First."),
        runs("count", "failed"),
        says("Done."),
      ]),
    );
    await chat().findByText("Done.");
    expect(chat().queryByText("First.")).toBeNull();
    expect(chat().getByRole("button", { name: "Ran count, failed" })).toBeTruthy();
    expect(chat().queryByText("check rows")).toBeNull();
    await user.click(chat().getByRole("button", { name: "Show steps" }));
    expect(chat().getByRole("button", { name: "Ran check rows, done" })).toBeTruthy();
    expect(chat().getByRole("button", { name: "Ran count, failed" })).toBeTruthy();
    await user.click(chat().getByRole("button", { name: "Hide steps" }));
    expect(chat().queryByText("check rows")).toBeNull();
    expect(chat().getByText("1 failed")).toBeTruthy();
  },
);

test("an archived project has the switch", async () => {
  const source = friendsSource();
  const { choose } = await open(source);
  await act(() => source.missions!.call("missions.archive", { id: missionId, archived: true }));
  await screen.findByText("This project is archived.");
  expect(await choose()).toBe("true");
});

test("a thread and a session show their steps whatever the switch says", async () => {
  const steps = () => [asks("Do it"), runs("git log"), starts("failed", "No"), says("Done.")];
  const { user } = await open(
    sourceWith([asks("Go")], { others: { laptop: steps(), mine: steps() } }),
  );
  act(() => showView({ ...project, thread: idOf("laptop") }));
  await waitFor(() => expect(root("laptop")).toBeTruthy());
  const isWhole = async (id: string) => {
    await waitFor(() =>
      expect(within(root(id)).getByRole("button", { name: /Ran a command/ })).toBeTruthy(),
    );
    expect(within(root(id)).queryByText(lost)).toBeNull();
  };
  await isWhole("laptop");
  for (const id of ["laptop", "mine"]) {
    act(() => showView({ kind: "session", id }));
    await waitFor(() => expect(root(id)).toBeTruthy());
    await isWhole(id);
    await user.click(screen.getByRole("button", { name: "Session menu" }));
    await screen.findByRole("menuitem", { name: "Your messages" });
    expect(screen.queryByRole("menuitemcheckbox", { name: "Show the steps" })).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  }
});

const rowHeight = 100;
const viewHeight = 500;

/** Puts the rows of the chat below each other, each as high as the others. */
function layOut() {
  const all = () => [...column().querySelectorAll("[data-rows] > *")];
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (!root()?.contains(this)) return new DOMRect();
    if (this === region()) return new DOMRect(0, 0, 600, viewHeight);
    const inside = all().flatMap((row, at) =>
      row === this || row.contains(this) || this.contains(row) ? [at] : [],
    );
    if (!inside.length) return new DOMRect();
    const top = inside[0]! * rowHeight - region().scrollTop;
    return new DOMRect(0, top, 600, inside.length * rowHeight);
  });
  const element = region();
  let top = Infinity;
  const height = () => Math.max(all().length * rowHeight, viewHeight);
  const define = (name: string, get: () => number, set?: (value: number) => void) =>
    Object.defineProperty(element, name, { configurable: true, get, ...(set && { set }) });
  define("clientHeight", () => viewHeight);
  define("scrollHeight", height);
  define(
    "scrollTop",
    () => Math.min(top, height() - viewHeight),
    (value) => (top = Math.max(0, Math.min(value, height() - viewHeight))),
  );
  fireEvent.scroll(element);
  return (value: number) => {
    fireEvent.wheel(element, { deltaY: -100 });
    element.scrollTop = value;
    fireEvent.scroll(element);
  };
}
const topOf = (element: Element) => element.getBoundingClientRect().top;

describe("a long chat", () => {
  const long = () =>
    Array.from({ length: 8 }, (_, index) => [
      asks(`Question ${index}`),
      runs(`look ${index}`),
      says(`Answer ${index}`),
    ]).flat();

  test("keeps what stands at the top of the view while steps come and go", async () => {
    const { choose } = await open(sourceWith(long()));
    await chat().findByText("Answer 7");
    const scrollTo = layOut();
    scrollTo(730);
    const answer = chat().getByText("Question 3");
    const before = topOf(answer);
    expect(before).toBe(-30);
    await choose();
    expect(work()).toBe(8);
    expect(topOf(answer)).toBe(before);
    await choose();
    expect(topOf(answer)).toBe(before);
  });

  test("gives the place of a step at the top to the row after it", async () => {
    localStorage.setItem(storageKey, JSON.stringify({ steps: true }));
    const { choose } = await open(sourceWith(long()));
    await chat().findByText("Answer 7");
    const scrollTo = layOut();
    scrollTo(1100);
    const step = chat().getAllByRole("button", { name: /Ran a command/ })[3]!;
    expect(topOf(step)).toBe(0);
    const answer = chat().getByText("Answer 3");
    expect(topOf(answer)).toBe(rowHeight);
    await choose();
    expect(topOf(answer)).toBe(0);
  });

  test("in Minimal the control holds its place and the turn stays open across a project setting change", async () => {
    writeSavedSetting("reader.mode", "Minimal");
    const items = long();
    items.splice(5, 0, says("Still looking."), runs("check"));
    const { choose, user } = await open(sourceWith(items));
    await chat().findByText("Answer 7");
    await choose();
    const scrollTo = layOut();
    const step = chat().getAllByRole("button", { name: "Show steps" })[1]!;
    scrollTo(region().scrollTop + topOf(step));
    expect(topOf(step)).toBe(0);
    expect(topOf(chat().getByText("Answer 1"))).toBe(rowHeight);
    await user.click(step);
    expect(chat().getByText("Ran 2 commands")).toBeTruthy();
    expect(chat().queryByText("Still looking.")).toBeNull();
    await choose();
    expect(chat().queryByText("Still looking.")).toBeNull();
    const hide = chat().getByRole("button", { name: "Hide steps" });
    expect(topOf(hide)).toBe(0);
    await user.click(hide);
    expect(topOf(chat().getByText("Answer 1"))).toBe(rowHeight);
  });

  test("in Minimal the linked pull request stays in place when project steps change", async () => {
    writeSavedSetting("reader.mode", "Minimal");
    localStorage.setItem(storageKey, JSON.stringify({ steps: true }));
    const url = "https://github.com/sample/garden/pull/7";
    const items = long();
    items.splice(5, 0, says("Opening it."), runs("gh pr create", "done", "open", url));
    const source = sourceWith(items);
    source.setLinks("chat", { pulls: [], issues: [], stacks: [] });
    await source.links("links.add", { session: "chat", url });
    const { choose } = await open(source);
    const card = () => chat().getByRole("list", { name: "Pull request opened" });
    await waitFor(card);
    const scrollTo = layOut();
    scrollTo(region().scrollTop + topOf(card()));
    expect(topOf(card())).toBe(0);
    expect(chat().queryByText("Opening it.")).toBeNull();
    const answerAt = topOf(chat().getByText("Answer 1"));
    const step = chat().getAllByRole("button", { name: "Show steps" })[1]!;
    const stepAt = topOf(step);
    await choose();
    expect(chat().queryByText("Opening it.")).toBeNull();
    expect(topOf(card())).toBe(0);
    expect(topOf(chat().getByText("Answer 1"))).toBe(answerAt);
    expect(topOf(step)).toBe(stepAt);
    await choose();
    expect(topOf(card())).toBe(0);
    expect(topOf(step)).toBe(stepAt);
  });

  test("stays at the end", async () => {
    const { choose } = await open(sourceWith(long()));
    await chat().findByText("Answer 7");
    layOut();
    const last = chat().getByText("Answer 7");
    const atEnd = viewHeight - rowHeight;
    for (let press = 0; press < 3; press++) {
      await choose();
      expect(topOf(last)).toBe(atEnd);
    }
  });
});

describe("pages that hold nothing but steps", () => {
  const many = (name: string) =>
    Array.from({ length: pageSize * 3 }, (_, index) => runs(`${name} ${index}`));

  test("do not end the way to the beginning", async () => {
    await open(sourceWith([asks("The first"), says("Hello."), ...many("a")]));
    expect(chat().queryByText("No messages yet")).toBeNull();
    for (let page = 0; page < 6 && !chat().queryByText("The first"); page++) await nextPage();
    expect(shown()).toEqual(["The first", "Hello."]);
  });

  test("a jump to a step shows the last row before it, and what comes after it is loaded", async () => {
    const items = [
      asks("The first"),
      says("Before."),
      ...many("a"),
      says("After."),
      ...many("b"),
      says("The end."),
    ];
    const source = sourceWith(items);
    await open(source);
    await chat().findByText("The end.");
    layOut();
    const row = source.getState()!.sessions.find(({ id }) => id === "chat")!;
    act(() => openSessionAt(source, row, pageSize * 3));
    for (let page = 0; page < 6 && !root().querySelector("[data-target]"); page++) await nextPage();
    expect(root().querySelector("[data-target]")?.textContent).toContain("Before.");
    for (let page = 0; page < 12 && !chat().queryByText("The end."); page++) await nextPage();
    expect(shown()).toEqual(["The first", "Before.", "After.", "The end."]);
  });
});
