import type { MissionPart } from "@whaleshark/protocol";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { writeSavedSetting } from "../saved-settings";
import { openSessionAt, type Session } from "../sessions";
import { currentView, getHistory, goBack, renderApp, showView } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { friends, missionId } from "../test/missions";
import {
  createMockSource,
  type ItemDraft,
  minute,
  olderPageDelay,
  session,
} from "../test/sessions";
import { pageSize } from "../test/timeline";
import { cardDelay } from "../ui/hover-card";

beforeEach(useFastClock);

type Sample = ReturnType<typeof friends>;
type SessionFields = NonNullable<Parameters<typeof session>[1]>;
type Source = ReturnType<typeof createMockSource>;

const idOf = (name: string) => name.padEnd(22, "_");
const list = { kind: "mission", machine: "local", id: missionId } as const;
const threadPlace = (name: string) => ({ ...list, thread: idOf(name) });
const view = () => currentView(getHistory());
const turn = { model: null, effort: null };
const mention = (name: string, title = `Thread ${name}`, own: string | null = name) => ({
  id: idOf(name),
  session: own,
  title,
});

let count = 0;
const at = () => Date.now() - 5 * minute;
type Draft = ItemDraft & { id: string };
const draft = (fields: object) => ({ id: `x${++count}`, time: at(), ...fields }) as Draft;
const asks = (text: string, fields: object = {}) => draft({ kind: "user", text, turn, ...fields });
const says = (text: string, fields: object = {}) =>
  draft({
    kind: "agent",
    author: "Sample agent",
    model: null,
    text,
    streaming: false,
    ...fields,
  });
const about = (act: string, ...threads: ReturnType<typeof mention>[]) =>
  draft({ kind: "threads", act, threads });
const news = (
  text: string,
  threads: ReturnType<typeof mention>[],
  { reported = threads.length, merged = 0, decided = 0 } = {},
) =>
  asks(text, {
    automatic: "mission",
    news: { reported, merged, decided, ...(threads.length && { threads }) },
  });

const partOf = (name: string, state: string, fields: Partial<MissionPart> = {}): MissionPart => ({
  id: idOf(name),
  title: `Thread ${name}`,
  detail: "",
  state,
  note: "",
  session: name,
  pullRequests: [],
  updatedAt: Date.now(),
  ...fields,
});
const sessionOf = (name: string, fields: SessionFields = {}) =>
  session(name, {
    title: name,
    state: "done",
    mission: { id: missionId, part: idOf(name) },
    ...fields,
  });

/** The sample project with a chat of its own, and with more threads. */
function sourceWith(
  chat: readonly Draft[],
  change: (sample: Sample) => void = () => {},
  timelines: Record<string, readonly Draft[]> = {},
) {
  const all = friends();
  change(all);
  const { sample, mission } = all;
  return createMockSource(
    { ...sample, timelines: { ...sample.timelines, ...timelines, chat: [...chat] } },
    { missions: [mission] },
  );
}
const add =
  (name: string, state: string, fields: SessionFields = {}) =>
  (all: Sample) => {
    all.mission.parts!.push(partOf(name, state));
    all.sample.sessions.push(sessionOf(name, fields));
  };

const chatPane = () => within(document.querySelector<HTMLElement>('[data-conversation="chat"]')!);
const conversation = (id: string) =>
  within(document.querySelector<HTMLElement>(`[data-conversation="${id}"]`)!);
const line = (name: string | RegExp) => chatPane().getByRole("button", { name });
/** The lines about threads, without the heads of the cards. */
const lines = () =>
  [
    ...document.querySelectorAll(
      '[data-conversation="chat"] [data-thread-line]:not([data-chat-card] *)',
    ),
  ].map((element) => element.getAttribute("aria-label"));
const scrollTo = (top: number) => {
  const region = chatPane().getByRole("region", { name: "Conversation" });
  Object.defineProperty(region, "clientHeight", { configurable: true, get: () => 500 });
  region.scrollTop = top;
  fireEvent.scroll(region);
};
/** What stands in the chat, in the order of the page. */
const order = (...texts: readonly string[]) => {
  const said = document.querySelector('[data-conversation="chat"] [data-column]')!.textContent!;
  const places = texts.map((text) => said.indexOf(text));
  expect(
    places.every((place) => place >= 0),
    `${texts.join(" / ")} in ${said}`,
  ).toBe(true);
  expect(places).toEqual(places.toSorted((a, b) => a - b));
};

async function open(source: Source, options: Parameters<typeof renderApp>[0] = {}) {
  const app = renderApp({ source, ...options });
  act(() => showView(list));
  await waitFor(() => expect(document.querySelector('[data-conversation="chat"]')).toBeTruthy());
  await chatPane().findAllByText(/./);
  return { ...app, source };
}
const put = (source: Source, id: string, fields: SessionFields) => {
  const row = source.getState()!.sessions.find((entry) => entry.id === id)!;
  act(() => source.put({ sessions: [{ ...row, ...fields } as Session] }));
};

describe("the state in a line", () => {
  test("is the one that the thread has now, in the words of its sign", async () => {
    const source = sourceWith(
      [
        asks("Go"),
        about(
          "started",
          mention("windows"),
          mention("laptop"),
          mention("invite"),
          mention("broken"),
        ),
        about("put-aside", mention("pairing")),
        about("put-aside", mention("held")),
        about("put-aside", mention("guide", "Guide", null)),
      ],
      (all) => {
        add("broken", "working", { state: "error" })(all);
        add("held", "checking", { state: "stopped" })(all);
      },
    );
    await open(source);
    await waitFor(() =>
      expect(lines()).toEqual([
        "Started the thread Windows installer, Waiting on you",
        "Started the thread Laptop between two networks, Working",
        "Started the thread Invite a friend by link, Idle",
        "Started the thread Thread broken, Failed, working",
        "Thread Pairing a phone, Resolved",
        "Thread Thread held, Stopped, Idle",
        "Thread First-run guide on the phone, Suggested",
      ]),
    );
    expect(line(/^Thread Thread held/).textContent).toContain("Stopped");

    put(source, "laptop", { state: "done" });
    put(source, "held", { state: "working" });
    expect(line("Started the thread Laptop between two networks, Idle")).toBeTruthy();
    expect(line("Thread Thread held, Working").textContent).not.toContain("Stopped");
  });

  test("a renamed thread has its new name in every line, and sentences keep their words", async () => {
    const source = sourceWith([
      asks("Go"),
      says("I start Laptop between two networks."),
      about("started", mention("laptop", "Old name")),
    ]);
    await open(source);
    await waitFor(() => expect(lines()).toEqual([expect.stringMatching(/Laptop between two/)]));
    const detail = source.missions!.known(missionId)!;
    const parts = detail.parts.map((part) =>
      part.id === idOf("laptop") ? { ...part, title: "Two\u202e networks" } : part,
    );
    vi.spyOn(source.missions!, "known").mockReturnValue({ ...detail, parts });
    put(source, "laptop", { state: "done" });
    expect(lines()).toEqual([expect.stringMatching(/^Started the thread Two.* networks, Idle$/)]);
    expect(line(/^Started/).querySelector("bdi [data-hidden-character='U+202E']")).toBeTruthy();
    expect(chatPane().getByText("I start Laptop between two networks.")).toBeTruthy();
  });

  test("a thread that is gone leads to its session, or to nothing", async () => {
    const { user } = await open(
      sourceWith([
        asks("Go"),
        about("put-aside", mention("removed", "Removed", "mine")),
        about("put-aside", mention("never", "Never\u202e begun", null)),
      ]),
    );
    const removed = await waitFor(() => line("Thread Removed"));
    expect(removed.querySelector("svg:not(.lucide-message-square)")).toBeNull();
    expect(removed.hasAttribute("data-card")).toBe(false);
    const plain = chatPane().getByText(/^Never/);
    expect(plain.closest("button")).toBeNull();
    expect(plain.closest("bdi")).toBeTruthy();
    expect(document.querySelector("[data-hidden-character='U+202E']")).toBeTruthy();
    await user.click(removed);
    expect(view()).toEqual({ kind: "session", id: "mine" });
  });

  test("before the project was read, a line has the name of that time and opens the thread", async () => {
    const source = sourceWith([asks("Go"), about("put-aside", mention("laptop", "Old name"))]);
    vi.spyOn(source.missions!, "known").mockReturnValue(undefined);
    const { user } = await open(source);
    const old = line("Thread Old name");
    expect(old.querySelectorAll("svg")).toHaveLength(1);
    await user.click(old);
    expect(view()).toEqual(threadPlace("laptop"));
  });

  test("an archived project keeps its lines", async () => {
    const source = sourceWith(
      [asks("Go"), says("One."), about("started", mention("laptop"))],
      ({ mission }) => {
        mission.mission.archivedAt = Date.now();
      },
    );
    const { user } = await open(source);
    await user.click(await waitFor(() => line(/^Started the thread Laptop between/)));
    expect(view()).toEqual(threadPlace("laptop"));
    expect(chatPane().queryByText(/^Threads work on their own/)).toBeNull();
  });
});

describe("suggested threads", () => {
  test("are lines with the titles that open nothing until there is a session", async () => {
    const source = sourceWith(
      [asks("Go"), says("Shall I?"), about("suggested", mention("guide", "Guide", null))],
      ({ mission }) => {
        mission.parts = [partOf("guide", "next", { session: null, title: "Guide" })];
        mission.named = { [idOf("guide")]: { suggestion: { card: "x" } } };
      },
    );
    await open(source);
    const row = await waitFor(() => chatPane().getByText("Guide"));
    expect(row.closest("button, a")).toBeNull();
    expect(row.closest("[data-column]")!.textContent).toContain("Suggested the thread Guide");
  });

  test("open the thread that was started from them", async () => {
    const { user } = await open(
      sourceWith([
        asks("Go"),
        says("Shall I?"),
        about("suggested", mention("laptop", "Laptop", null)),
      ]),
    );
    await user.click(await waitFor(() => line(/^Suggested the thread Laptop/)));
    expect(view()).toEqual(threadPlace("laptop"));
  });
});

describe("a sentence that is not on the page", () => {
  const alone = () => document.querySelectorAll("[data-loose] [data-thread-line]").length;

  test("gets its line when the days before are shown", async () => {
    const yesterday = { time: Date.now() - 24 * 60 * minute };
    const { user } = await open(
      sourceWith([
        asks("Go", yesterday),
        says("One.", yesterday),
        about("started", mention("laptop")),
      ]),
    );
    expect(alone()).toBe(1);
    await user.click(line(/^Yesterday and before/));
    expect(alone()).toBe(0);
    order("One.", "Laptop between two networks");
  });

  test("gets its line when an older page arrives", async () => {
    const rest = Array.from({ length: pageSize - 1 }, (_, index) => asks(`Question ${index}`));
    await open(
      sourceWith([asks("Go"), says("One."), about("started", mention("laptop")), ...rest]),
    );
    expect(chatPane().queryByText("One.")).toBeNull();
    expect(alone()).toBe(1);
    scrollTo(0);
    await chatPane().findByText("One.");
    expect(alone()).toBe(0);
    order("One.", "Laptop between two networks", "Question 0");
  });

  test("gets its line when the part after a gap was read", async () => {
    const step = () =>
      draft({
        kind: "tool",
        tool: { kind: "command", command: "ls", output: "", outputTruncated: false, exitCode: 0 },
        status: "done",
        duration: 1,
      });
    const steps = Array.from({ length: pageSize * 2 }, step);
    const { source } = await open(
      sourceWith([asks("Go"), about("started", mention("laptop")), ...steps, says("Later.")]),
    );
    const chat = source.getState()!.sessions.find(({ id }) => id === "chat")!;
    act(() => openSessionAt(source, chat, 2));
    await chatPane().findByText("Go");
    expect(alone()).toBe(1);
    for (let page = 0; page < 3 && !chatPane().queryByText("Later."); page++) {
      scrollTo(0);
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay * 2));
    }
    expect(await chatPane().findByText("Later.")).toBeTruthy();
    expect(alone()).toBe(0);
    order("Later.", "Laptop between two networks");
  });
});

describe("a press on a line", () => {
  const two = () =>
    sourceWith([
      asks("Go"),
      says("Both start."),
      about("started", mention("laptop"), mention("invite")),
    ]);

  test("opens the thread beside the chat, whose draft stays, and Enter and Space do too", async () => {
    const { user } = await open(two());
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    await user.type(box, "Half a sentence");
    const laptop = await waitFor(() => line(/^Started the thread Laptop/));
    const invite = line(/^Started the thread Invite/);
    await user.click(laptop);
    expect(view()).toEqual(threadPlace("laptop"));
    expect(box.value).toBe("Half a sentence");
    act(() => invite.focus());
    await user.keyboard("{Enter}");
    expect(view()).toEqual(threadPlace("invite"));
    act(() => laptop.focus());
    await user.keyboard(" ");
    expect(view()).toEqual(threadPlace("laptop"));
  });

  test("the line of the open thread is marked while the pane shows it", async () => {
    const { user } = await open(two());
    const laptop = await waitFor(() => line(/^Started the thread Laptop/));
    const invite = line(/^Started the thread Invite/);
    const current = () => [laptop, invite].map((one) => one.getAttribute("aria-current"));
    expect(current()).toEqual([null, null]);
    await user.click(laptop);
    expect(current()).toEqual(["true", null]);
    await user.click(invite);
    expect(current()).toEqual([null, "true"]);
    await user.click(screen.getByRole("tab", { name: /^Context/ }));
    expect(current()).toEqual([null, null]);
    await user.click(screen.getByRole("tab", { name: /^Threads/ }));
    expect(current()).toEqual([null, "true"]);
    await user.click(screen.getByRole("button", { name: /^Project pane/ }));
    expect(current()).toEqual([null, null]);
  });

  test("more than four lines end with a button for the rest", async () => {
    const names = ["windows", "laptop", "invite", "pairing", "guide"];
    const { user } = await open(
      sourceWith([
        asks("Go"),
        says("All start."),
        about("started", ...names.map((name) => mention(name))),
      ]),
    );
    expect(lines()).toHaveLength(3);
    await user.click(line("and 2 more"));
    expect(lines()).toHaveLength(5);
    expect(chatPane().queryByRole("button", { name: /^and / })).toBeNull();
  });
});

describe("the card", () => {
  const card = () => document.querySelector<HTMLElement>("[data-hover-card]");
  const start = async () => {
    const app = await open(
      sourceWith([
        asks("Go"),
        says(`See [the laptop](thread:${idOf("laptop")}).`),
        about("started", mention("windows"), mention("laptop")),
      ]),
    );
    return { ...app, windows: await waitFor(() => line(/^Started the thread Windows/)) };
  };
  const rests = () =>
    act(() => {
      vi.advanceTimersByTime(cardDelay * 2);
    });

  test("says what is known of the thread, as the description of the line does, and opens it", async () => {
    const { user, windows } = await start();
    fireEvent.pointerOver(windows, { pointerType: "mouse", buttons: 0 });
    rests();
    await waitFor(() => expect(card()).toBeTruthy());
    for (const text of ["Waiting on you", "Windows installer", "Approval"])
      expect(within(card()!).getByText(text)).toBeTruthy();
    expect(windows.getAttribute("aria-description")).toBe(
      "Waiting on you. Windows installer. Approval",
    );
    await user.click(within(card()!).getByText("Open thread"));
    expect(view()).toEqual(threadPlace("windows"));
    await waitFor(() => expect(card()).toBeNull());
  });

  test("opens with the keyboard, also at a link in the text", async () => {
    const { user } = await start();
    await user.keyboard("{Tab}");
    act(() => line(/the laptop/).focus());
    rests();
    await waitFor(() => expect(card()?.textContent).toContain("Laptop between two networks"));
  });

  test("does not open with a finger", async () => {
    const { windows } = await start();
    fireEvent.pointerOver(windows, { pointerType: "touch", buttons: 0 });
    rests();
    expect(card()).toBeNull();
  });
});

describe("news", () => {
  const report = "“Laptop between two networks” ended its turn:\nIt works.";

  test("about one thread is the line above the answer, with its report behind an arrow", async () => {
    const { user } = await open(sourceWith([news(report, [mention("laptop")]), says("It works.")]));
    await waitFor(() =>
      expect(line("News from the thread Laptop between two networks, Working")).toBeTruthy(),
    );
    expect(chatPane().queryByText(/ended its turn/)).toBeNull();
    const arrow = line("What was reported");
    expect(arrow.getAttribute("aria-expanded")).toBe("false");
    await user.click(arrow);
    expect(chatPane().getByText(/ended its turn/)).toBeTruthy();
    expect(lines()).toHaveLength(1);
    order("Laptop between two networks", "ended its turn", "It works.");
    await user.click(line(/^News from/));
    expect(view()).toEqual(threadPlace("laptop"));
  });

  test("about several threads opens to their lines, the reports and the steps", async () => {
    const step = draft({
      kind: "tool",
      tool: {
        kind: "command",
        command: "git log",
        output: "",
        outputTruncated: false,
        exitCode: 0,
      },
      status: "done",
      duration: 1,
    });
    const threads = ["laptop", "invite", "windows"].map((name) => mention(name));
    const { user } = await open(
      sourceWith([news(report, threads, { merged: 2, decided: 1 }), step, says("All of it.")]),
    );
    const toggle = line("3 threads");
    expect(toggle.title).toBe("3 threads reported · 2 parts merged · 1 decision");
    expect(lines()).toEqual([]);
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => expect(lines()).toHaveLength(3));
    expect(chatPane().getByText(/ended its turn/)).toBeTruthy();
    expect(chatPane().getByText(/1 command|Ran|git log/)).toBeTruthy();
  });

  test("stays quiet until a sentence comes, and stays open then", async () => {
    const { user, source } = await open(
      sourceWith([news(report, [mention("laptop"), mention("invite")], { merged: 1 })]),
    );
    const toggle = line("2 threads reported · 1 part merged");
    expect(document.querySelector("[data-curve]")).toBeNull();
    await user.click(toggle);
    act(() => void source.write("chat", says("Both are done.")));
    await chatPane().findByText("Both are done.");
    expect(line("2 threads")).toBe(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(chatPane().getByText(/ended its turn/)).toBeTruthy();
    await user.click(toggle);
    expect(document.querySelectorAll('[data-curve="below"]')).toHaveLength(1);
  });

  test("with twenty names says that there may be more", async () => {
    const threads = Array.from({ length: 20 }, (_, index) => mention(`n${index}`));
    await open(sourceWith([news(report, threads), says("A lot.")]));
    expect(line("20 or more threads")).toBeTruthy();
  });

  test("without names looks as before, also above a line for a thread that was written to", async () => {
    const { user } = await open(
      sourceWith([
        news(report, [], { reported: 3, decided: 1 }),
        about("sent", mention("laptop")),
        says("Noted."),
      ]),
    );
    const toggle = line("3 sessions reported · 1 decision");
    order("3 sessions reported", "Laptop between two networks", "Noted.");
    await user.click(toggle);
    expect(chatPane().getByText(/ended its turn/)).toBeTruthy();
  });

  test("and a message to a thread are one line, with each thread once", async () => {
    const { user } = await open(
      sourceWith([
        news(report, [mention("laptop")]),
        about("sent", mention("laptop"), mention("invite")),
        says("Noted."),
      ]),
    );
    await user.click(line("2 threads"));
    await waitFor(() =>
      expect(lines()).toEqual([
        "News from the thread Laptop between two networks, Working",
        "Wrote to the thread Invite a friend by link, Idle",
      ]),
    );
  });

  test("several messages to threads above one sentence open to their lines", async () => {
    const { user } = await open(
      sourceWith([
        asks("Go"),
        about("sent", mention("laptop")),
        about("sent", mention("invite")),
        says("Passed on."),
      ]),
    );
    expect(lines()).toEqual([]);
    await user.click(line("2 threads"));
    expect(lines()).toHaveLength(2);
    order("2 threads", "Laptop between two networks", "Invite a friend by link", "Passed on.");
  });

  test("has a row for each message where the reader does not join them", async () => {
    act(() => writeSavedSetting("reader.mode", "Full"));
    onTestFinished(() => act(() => writeSavedSetting("reader.mode", "Balanced")));
    await open(
      sourceWith([
        news(report, [mention("laptop"), mention("invite")]),
        news(report, [mention("windows")]),
        says("Noted."),
      ]),
    );
    expect(line("2 threads reported")).toBeTruthy();
    expect(line(/^News from the thread/)).toBeTruthy();
    expect(line("What was reported")).toBeTruthy();
  });

  test.each(["Full", "Minimal"] as const)(
    "says above its row in %s when the model changed with it",
    async (mode) => {
      act(() => writeSavedSetting("reader.mode", mode));
      onTestFinished(() => act(() => writeSavedSetting("reader.mode", "Balanced")));
      const withModel = (model: string) => ({ turn: { model, effort: null } });
      await open(
        sourceWith([
          asks("Go", withModel("model-one")),
          says("Started."),
          { ...news(report, [mention("laptop")]), ...withModel("model-two") },
          says("It works."),
          asks("Thanks", withModel("model-two")),
        ]),
      );
      order("Started.", "model-two", "Laptop between two networks", "It works.", "Thanks");
      expect(chatPane().getAllByText(/model-two/)).toHaveLength(1);
    },
  );
});

describe("a link to a thread", () => {
  const text = [
    `- [the laptop](thread:${idOf("laptop")})`,
    `- **[the installer](thread:${idOf("windows")})**`,
    `- [an unknown one](thread:${idOf("unknown")})`,
    "- [a broken one](thread:short)",
  ].join("\n");

  test("opens it from a list and from bold text, and is plain words without a thread", async () => {
    const { user } = await open(sourceWith([asks("Go"), says(text)]));
    const laptop = await waitFor(() => line("the laptop"));
    expect(laptop.querySelector(".lucide-message-square")).toBeTruthy();
    expect(laptop.getAttribute("aria-description")).toMatch(/^Working\. Laptop between/);
    const installer = line("the installer");
    expect(installer.closest("strong")).toBeTruthy();
    expect(installer.querySelector(".lucide-message-square")).toBeNull();
    for (const words of ["an unknown one", "a broken one"])
      expect(chatPane().getByText(words).closest("button, a")).toBeNull();
    expect(document.querySelector('a[href^="thread"]')).toBeNull();
    await user.click(installer);
    expect(view()).toEqual(threadPlace("windows"));
  });

  test("is plain words in a conversation that is no chat of a project", async () => {
    const source = sourceWith([], () => {}, { mine: [says(text)], invite: [says(text)] });
    renderApp({ source });
    act(() => showView({ kind: "session", id: "mine" }));
    expect((await screen.findByText("the laptop")).closest("button, a")).toBeNull();
    act(() => showView(threadPlace("invite")));
    expect((await conversation("invite").findByText("the laptop")).closest("button, a")).toBeNull();
  });

  test("never shows its address while the text arrives", async () => {
    const { source } = await open(sourceWith([asks("Go")]));
    const whole = `See [the laptop](thread:${idOf("laptop")}).`;
    const id = "live";
    for (const end of [22, 25, 40, whole.length]) {
      const streaming = end < whole.length;
      act(() => void source.write("chat", says(whole.slice(0, end), { id, streaming })));
      await chatPane().findByText(/the laptop/);
      expect(document.querySelector("[data-column]")!.textContent).not.toMatch(/thread:|\]\(/);
    }
    expect(await waitFor(() => line("the laptop"))).toBeTruthy();
  });
});

describe("an entry of a list in the chat", () => {
  const to = (name: string) => `[the ${name}](thread:${idOf(name)})`;
  /** Whether the paragraph around some words has a line through it. */
  const isStruck = (words: string | RegExp) =>
    chatPane().getByText(words).closest("[data-leaf]")!.classList.contains("line-through");
  const resolved = (source: Source, name: string, isResolved: boolean) =>
    act(() =>
      source.missions!.call("missions.changeThread", {
        id: missionId,
        thread: idOf(name),
        resolved: isResolved,
      }),
    );

  test("is struck through while its thread is resolved, and stays a link", async () => {
    const { source, user } = await open(
      sourceWith([
        asks("Go"),
        says(
          [
            `- ${to("invite")} can be read`,
            `- ${to("pairing")} was done first`,
            `- ${to("laptop")} and ${to("pairing")} go together`,
            "",
            `So ${to("pairing")} is behind us.`,
          ].join("\n"),
        ),
      ]),
    );
    const entry = await chatPane().findByText(/can be read/);
    expect(isStruck(/can be read/)).toBe(false);
    expect(isStruck(/was done first/)).toBe(true);
    expect(isStruck(/go together/)).toBe(false);
    expect(isStruck(/is behind us/)).toBe(false);
    await resolved(source, "invite", true);
    await waitFor(() => expect(isStruck(/can be read/)).toBe(true));
    expect(chatPane().getByText(/can be read/)).toBe(entry);
    await resolved(source, "invite", false);
    await waitFor(() => expect(isStruck(/can be read/)).toBe(false));
    await user.click(chatPane().getAllByRole("button", { name: "the pairing" })[0]!);
    expect(view()).toEqual(threadPlace("pairing"));
  });

  test("does not strike the entries inside it, nor one of a thread that nobody knows", async () => {
    await open(
      sourceWith([
        asks("Go"),
        says(`- ${to("pairing")} outside\n  - ${to("laptop")} inside\n- ${to("nobody")} is gone`),
      ]),
    );
    await waitFor(() => expect(isStruck(/outside/)).toBe(true));
    expect(isStruck(/inside/)).toBe(false);
    expect(isStruck(/is gone/)).toBe(false);
  });

  test("is as any other in a session that leads no project", async () => {
    renderApp({ source: sourceWith([], () => {}, { mine: [says(`- ${to("pairing")} is done`)] }) });
    act(() => showView({ kind: "session", id: "mine" }));
    const words = await screen.findByText(/is done/);
    expect(words.closest("[data-leaf]")!.classList.contains("line-through")).toBe(false);
  });
});

describe("what the coordinator tells a thread", () => {
  const from = { from: { session: "chat" } };
  const file = { id: "f", name: "sketch.png", kind: "image", size: 1200 };
  const started = () => [
    asks("Write a page to invite a friend.", { ...from, attachments: [file] }),
    says("I start."),
    asks("Make the link short.", from),
    asks("A word from another session.", { from: { session: "mine" } }),
    asks("My own word."),
  ];
  const source = () => sourceWith([asks("Go"), says("Hello.")], () => {}, { invite: started() });

  test("is a quiet line that opens to the exact words, the file and the way to the chat", async () => {
    const { user } = await open(source());
    act(() => showView(threadPlace("invite")));
    const invite = () => conversation("invite");
    const task = await waitFor(() =>
      invite().getByRole("button", { name: "Task from the coordinator" }),
    );
    expect(invite().getByRole("button", { name: "From the coordinator" })).toBeTruthy();
    expect(invite().queryByText("Write a page to invite a friend.")).toBeNull();
    for (const bubble of ["A word from another session.", "My own word."])
      expect(invite().getByText(bubble)).toBeTruthy();
    await user.click(task);
    expect(invite().getByText("Write a page to invite a friend.")).toBeTruthy();
    expect(invite().getByText(/sketch\.png/)).toBeTruthy();
    expect(invite().queryByText("Make the link short.")).toBeNull();
    await user.click(invite().getByRole("button", { name: "Show the chat" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" })),
    );
    expect(view()).toEqual(threadPlace("invite"));
  });

  test("is no such line when it passed on what the person wrote", async () => {
    const invite = [
      asks("Write a page.", { ...from, forwarded: {} }),
      says("I start."),
      asks("As in [the footer](thread:766izfh9qBxFkaLASMFc1w).", from),
    ];
    const { user } = await open(sourceWith([asks("Go"), says("Hello.")], () => {}, { invite }));
    act(() => showView(threadPlace("invite")));
    const thread = () => conversation("invite");
    expect(await waitFor(() => thread().getByText("Write a page."))).toBeTruthy();
    expect(thread().getByText("Passed on from the project chat")).toBeTruthy();
    expect(thread().queryByRole("button", { name: "Task from the coordinator" })).toBeNull();
    await user.click(thread().getByRole("button", { name: "From the coordinator" }));
    expect(thread().getByText("As in the footer.")).toBeTruthy();
  });

  test.each([
    ["Started from a suggestion", {}],
    ["Started from a suggestion that you changed", { changed: true }],
  ])("reads %j when it began as a suggestion", async (words, suggestion) => {
    const invite = [
      asks("Write a page.", { ...from, suggestion }),
      says("I start."),
      asks("Make the link short.", from),
    ];
    const { user } = await open(sourceWith([asks("Go"), says("Hello.")], () => {}, { invite }));
    act(() => showView(threadPlace("invite")));
    const thread = () => conversation("invite");
    const first = await waitFor(() => thread().getByRole("button", { name: words }));
    expect(thread().queryByRole("button", { name: "Task from the coordinator" })).toBeNull();
    expect(thread().getByRole("button", { name: "From the coordinator" })).toBeTruthy();
    expect(thread().queryByText("Write a page.")).toBeNull();
    await user.click(first);
    expect(thread().getByText("Write a page.")).toBeTruthy();
    expect(thread().getByRole("button", { name: "Show the chat" })).toBeTruthy();
  });

  test("leads from the page of the thread to the chat", async () => {
    const { user } = await open(source());
    act(() => showView({ kind: "session", id: "invite" }));
    await user.click(await screen.findByRole("button", { name: "Task from the coordinator" }));
    await user.click(screen.getByRole("button", { name: "Show the chat" }));
    expect(view()).toMatchObject(list);
    await waitFor(() => expect(chatPane().getByText("Hello.")).toBeTruthy());
  });

  test("opens when a search leads to it", async () => {
    const { source: given } = await open(source());
    const row = given.getState()!.sessions.find(({ id }) => id === "invite")!;
    act(() => openSessionAt(given, row, 3));
    expect(await conversation("invite").findByText("Make the link short.")).toBeTruthy();
    expect(conversation("invite").queryByText("Write a page to invite a friend.")).toBeNull();
  });
});

describe("the first threads", () => {
  const words = "Threads work on their own. You can go on writing here.";
  const only = (created: number) => (all: Sample) => {
    all.mission.parts = [partOf("laptop", "working"), partOf("guide", "next", { session: null })];
    all.mission.asks = [];
    all.sample.sessions = [
      ...all.sample.sessions.filter(({ id }) => id === "chat"),
      sessionOf("laptop", { created }),
    ];
  };
  const chat = () => [asks("Go"), says("One thread."), about("started", mention("laptop"))];

  test("have one sentence below them until the person writes again", async () => {
    const { source } = await open(sourceWith(chat(), only(Date.now())));
    expect(await chatPane().findByText(words)).toBeTruthy();
    order("One thread.", "Thread laptop", words);
    act(() => void source.write("chat", asks("Another thing")));
    await chatPane().findByText("Another thing");
    expect(chatPane().queryByText(words)).toBeNull();
  });

  test("have it also when the person only gave a goal", async () => {
    await open(sourceWith(chat().slice(1), only(Date.now())));
    expect(await chatPane().findByText(words)).toBeTruthy();
  });

  test("a project with an older thread never has the sentence", async () => {
    await open(sourceWith(chat(), only(Date.now() - 60 * minute)));
    await waitFor(() => expect(lines()).toHaveLength(1));
    expect(chatPane().queryByText(words)).toBeNull();
  });
});

describe("coming back", () => {
  const key = "whaleshark.seen-places";
  const chat = () => [
    asks("One", { id: "c1" }),
    says("Two", { id: "c2" }),
    says("Three", { id: "c3" }),
  ];
  const isUnread = ({ sample }: Sample) => {
    sample.sessions = sample.sessions.map((row) =>
      row.id === "chat" ? { ...row, unread: true } : row,
    );
  };
  const kept = () =>
    (JSON.parse(localStorage.getItem(key) ?? "{}") as object)["local/chat" as never];
  const newLine = () => chatPane().queryByText("New");
  const focus = (isFocused: boolean) => {
    const spy = vi.spyOn(document, "hasFocus").mockReturnValue(isFocused);
    onTestFinished(() => spy.mockRestore());
    return spy;
  };

  test("New stands above the first message not seen, and the chat is still marked as read", async () => {
    focus(true);
    localStorage.setItem(key, JSON.stringify({ "local/chat": 1 }));
    const source = sourceWith(chat(), isUnread);
    const seen = vi.spyOn(source, "markSeen");
    await open(source);
    await waitFor(() => expect(seen).toHaveBeenCalledWith("chat"));
    order("One", "New", "Two", "Three");
    await waitFor(() => expect(kept()).toBe(3));
    act(() => void source.write("chat", says("Four")));
    await chatPane().findByText("Four");
    order("One", "New", "Two", "Four");
    await waitFor(() => expect(kept()).toBe(4));
  });

  test.each([
    ["nothing is known", null],
    ["the value is broken", "{"],
    ["the place is no number", '{"local/chat":"one"}'],
    ["nothing is new", '{"local/chat":3}'],
  ])("there is no line when %s", async (_name, value) => {
    focus(true);
    if (value !== null) localStorage.setItem(key, value);
    await open(sourceWith(chat(), isUnread));
    await chatPane().findByText("Three");
    expect(newLine()).toBeNull();
  });

  test("a storage that refuses the place is no error", async () => {
    focus(true);
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Full");
    });
    onTestFinished(() => set.mockRestore());
    await open(sourceWith(chat(), isUnread));
    expect(await chatPane().findByText("Three")).toBeTruthy();
  });

  test("the line comes when the window comes back, and goes with a message of the person", async () => {
    const hasFocus = focus(true);
    const { source } = await open(sourceWith(chat()));
    await waitFor(() => expect(kept()).toBe(3));
    hasFocus.mockReturnValue(false);
    act(() => void source.write("chat", says("While away")));
    put(source, "chat", { unread: true });
    await chatPane().findByText("While away");
    expect(newLine()).toBeNull();
    expect(kept()).toBe(3);
    hasFocus.mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event("focus")));
    order("Three", "New", "While away");
    put(source, "chat", { unread: false });
    expect(newLine()).toBeTruthy();
    act(() => void source.write("chat", asks("My answer")));
    await chatPane().findByText("My answer");
    expect(newLine()).toBeNull();
  });

  const many = (count: number) =>
    Array.from({ length: count }, (_, index) => says(`Text ${index}`));

  test("the line stays when an older page brings the last message of the person", async () => {
    focus(true);
    localStorage.setItem(key, JSON.stringify({ "local/chat": pageSize }));
    const { source } = await open(sourceWith([asks("Go"), ...many(pageSize + 10)], isUnread));
    await waitFor(() => expect(newLine()).toBeTruthy());
    expect(chatPane().queryByText("Go")).toBeNull();
    scrollTo(0);
    await chatPane().findByText("Go");
    order("Go", `Text ${pageSize - 2}`, "New", `Text ${pageSize - 1}`);
    act(() => void source.write("chat", asks("My answer")));
    await chatPane().findByText("My answer");
    expect(newLine()).toBeNull();
  });

  test("the line stays when the part after a gap brings the last message of the person", async () => {
    focus(true);
    localStorage.setItem(key, JSON.stringify({ "local/chat": 1 }));
    const { source } = await open(
      sourceWith(
        [says("First"), ...many(pageSize), asks("Go"), ...many(pageSize), says("Last")],
        isUnread,
      ),
    );
    const chat = source.getState()!.sessions.find(({ id }) => id === "chat")!;
    act(() => openSessionAt(source, chat, 2));
    await chatPane().findByText("First");
    order("First", "New");
    expect(chatPane().queryByText("Go")).toBeNull();
    for (let page = 0; page < 3 && !chatPane().queryByText("Last"); page++) {
      scrollTo(0);
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay * 2));
    }
    order("First", "New", "Go", "Last");
  });

  test("the line goes when the person leaves the chat", async () => {
    focus(true);
    localStorage.setItem(key, JSON.stringify({ "local/chat": 1 }));
    const { source } = await open(sourceWith(chat(), isUnread));
    await waitFor(() => expect(newLine()).toBeTruthy());
    put(source, "chat", { unread: false });
    act(() => showView({ kind: "session", id: "mine" }));
    act(goBack);
    await waitFor(() => expect(chatPane().getByText("Three")).toBeTruthy());
    expect(newLine()).toBeNull();
  });

  test("other sessions have neither line", async () => {
    focus(true);
    renderApp({ source: sourceWith([], () => {}, { mine: [asks("One"), says("Two")] }) });
    act(() => showView({ kind: "session", id: "mine" }));
    await screen.findByText("Two");
    expect(document.querySelector("[data-moment]")).toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
  });
});
