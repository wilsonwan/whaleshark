import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import {
  missionLooksFeature,
  missionMovesFeature,
  missionNamesFeature,
  missionsFeature,
} from "@whaleshark/protocol";
import { createMachinesStore } from "../machines";
import { getMemory, selectTarget } from "../new-session";
import { loadMergedSource, MissionError } from "../sessions";
import {
  currentView,
  file,
  folder,
  getHistory,
  type MockOptions,
  renderApp,
  showView,
} from "../test/app";
import { machinesConnected } from "../test/connections";
import { useFastClock } from "../test/fast-clock";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { friendsSource } from "../test/missions";
import { connectedState } from "../test/server";
import { createMockSource, project, session } from "../test/sessions";
import { restoreRealTimers } from "../test/timers";

afterEach(restoreRealTimers);

type Source = ReturnType<typeof createMockSource>;

const trusted = (id: string, name: string) => ({ ...project(id, name), trust: "trusted" as const });

const empty = (options?: MockOptions) =>
  createMockSource(
    { projects: [trusted("p1", "whale"), trusted("p2", "website")], sessions: [session("mine")] },
    options,
  );

const features = (source: Source, ...names: string[]) =>
  act(() =>
    source.missions!.sync({
      source: "server",
      live: true,
      machine: null,
      tooOld: false,
      state: connectedState(0, "0.0.0", [missionsFeature, ...names]),
    }),
  );

const away = (source: Source) =>
  act(() =>
    source.missions!.sync({
      source: "server",
      live: false,
      machine: null,
      tooOld: false,
      state: { state: "connecting", machine: "local", socket: "demo" },
    }),
  );

const dialog = (name: string) => screen.getByRole("dialog", { name });
const form = () => within(dialog("New project"));
const name = () => form().getByRole<HTMLInputElement>("textbox", { name: "Name" });
const goal = () => form().getByRole<HTMLTextAreaElement>("textbox", { name: "Goal" });
const button = (label: string | RegExp) => form().getByRole("button", { name: label });
const plus = () => button("Add context");
const looks = () => within(dialog("Icon and colour"));
const picture = () => button("Icon and colour").querySelector("svg, span")!;
const focused = () => document.activeElement;

async function open(source = empty()) {
  const app = renderApp({ source });
  const call = vi.spyOn(source.missions!, "call");
  const begin = async () => {
    await app.user.click(screen.getByRole("button", { name: "Projects" }));
    await app.user.click(await screen.findByRole("button", { name: "New project" }));
    await screen.findByRole("dialog", { name: "New project" });
    await waitFor(() => expect(focused()).toBe(name()));
  };
  await begin();
  const made = () =>
    call.mock.calls.filter(([method]) => method === "missions.create").map(([, params]) => params);
  return { ...app, source, call, made, begin };
}

type App = Awaited<ReturnType<typeof open>>;

const isShown = () => waitFor(() => expect(currentView(getHistory()).kind).toBe("mission"));

describe("creating", () => {
  test("a name and Enter are enough, and only what was given is sent", async () => {
    const { user, made } = await open();
    await user.keyboard("Tea timer{Enter}");
    await isShown();
    expect(made()).toEqual([
      {
        title: "Tea timer",
        icon: "☕\uFE0E",
        color: "pink",
        coordinator: expect.any(Object),
        worker: expect.any(Object),
        maxSessions: 4,
        rules: expect.stringContaining("Ask before a release"),
      },
    ]);
    const message = await screen.findByRole("textbox", { name: "Message" });
    await waitFor(() => expect(focused()).toBe(message));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("a goal and a folder are sent, and Control and Enter create from every field", async () => {
    const { user, made } = await open();
    await user.keyboard("  The new shop {Tab}People can{Enter}order.");
    expect(goal().value).toBe("People can\norder.");
    await addFolder({ user }, "website");
    act(() => goal().focus());
    await user.keyboard("{Control>}{Enter}{/Control}");
    await isShown();
    expect(made()).toMatchObject([
      { title: "The new shop", goal: "People can\norder.", folders: ["p2"], endless: false },
    ]);
  });

  test("Control and Enter create from the rules too", async () => {
    const { user, made } = await open();
    await user.keyboard("Kites");
    await user.click(button("Models, limits and rules"));
    await user.click(form().getByRole("textbox", { name: "Rules" }));
    await user.keyboard("{Control>}{Enter}{/Control}");
    await isShown();
    expect(made()).toHaveLength(1);
  });

  test("two quick presses make one project, and the button says that it works", async () => {
    const source = empty();
    const create = source.missions!.call;
    const { user, call, made } = await open(source);
    let answer = () => {};
    await user.keyboard("Kites");
    call.mockImplementationOnce(async (method, params) => {
      await new Promise<void>((resolve) => (answer = resolve));
      return create(method, params);
    });
    fireEvent.click(button("Create project"));
    fireEvent.keyDown(name(), { key: "Enter" });
    expect(button("Creating…").ariaDisabled).toBe("true");
    fireEvent.click(button("Creating…"));
    fireEvent.keyDown(name(), { key: "Escape" });
    expect(made()).toHaveLength(1);
    await act(async () => answer());
    await isShown();
    expect(made()).toHaveLength(1);
  });

  test("Enter that ends a composed word creates nothing", async () => {
    const { user, made } = await open();
    await user.keyboard("Kites");
    fireEvent.keyDown(name(), { key: "Enter", isComposing: true });
    expect(made()).toEqual([]);
    expect(button("Create project")).toBeTruthy();
  });

  test("a missing name is said at the field, until the first letter", async () => {
    const { user, made } = await open();
    act(() => goal().focus());
    await user.click(button("Create project"));
    expect(name().ariaInvalid).toBe("true");
    expect(form().getByRole("alert").textContent).toBe("Give the project a name.");
    expect(name().getAttribute("aria-describedby")).toBe(form().getByRole("alert").id);
    expect(focused()).toBe(name());
    expect(made()).toEqual([]);
    await user.keyboard("K");
    expect(form().queryByRole("alert")).toBeNull();
    expect(name().ariaInvalid).toBeNull();
  });

  test("a problem in the folded part opens it", async () => {
    const { user, made } = await open();
    await user.keyboard("Kites");
    await user.click(button("Models, limits and rules"));
    const rules = form().getByRole("textbox", { name: "Rules" });
    fireEvent.change(rules, { target: { value: "x".repeat(20_001) } });
    await user.click(button("Models, limits and rules"));
    await user.click(button("Create project"));
    expect(button("Models, limits and rules").ariaExpanded).toBe("true");
    expect(form().getByText("The rules are too long.")).toBeTruthy();
    expect(focused()).toBe(form().getByRole("textbox", { name: "Rules" }));
    expect(made()).toEqual([]);
  });

  test("a call that fails keeps every word and says why", async () => {
    const { user, call } = await open();
    await user.keyboard("Kites{Tab}Sell kites.");
    call.mockRejectedValueOnce(new Error("The disk is full."));
    await user.click(button("Create project"));
    expect((await form().findByRole("alert")).textContent).toBe("The disk is full.");
    expect([name().value, goal().value]).toEqual(["Kites", "Sell kites."]);
    await user.click(button("Create project"));
    await isShown();
  });

  test("nothing is sent while the computer is away, and the form says so", async () => {
    const { user, source, made } = await open();
    await user.keyboard("Kites");
    away(source);
    await user.keyboard("{Enter}");
    expect(form().getByRole("alert").textContent).toMatch(/^Nothing was sent, .* not connected\.$/);
    expect(made()).toEqual([]);
    expect(name().value).toBe("Kites");
  });

  test("“Has no end” is fixed until there is a goal", async () => {
    const { user, made } = await open();
    await user.keyboard("Kites");
    await user.click(button("Models, limits and rules"));
    const noEnd = () => form().getByRole("switch", { name: "Has no end" });
    expect(noEnd().ariaChecked).toBe("true");
    expect(noEnd().ariaDisabled).toBe("true");
    expect(form().getByText("A project needs a goal before it can have an end")).toBeTruthy();
    await user.type(goal(), "Sell kites.");
    expect(noEnd().ariaChecked).toBe("false");
    await user.click(noEnd());
    await user.click(button("Create project"));
    await isShown();
    expect(made()).toMatchObject([{ goal: "Sell kites.", endless: true }]);
  });

  test("the folded part says the choice in short", async () => {
    const { user } = await open();
    const short = () =>
      document.getElementById(button("Models, limits and rules").getAttribute("aria-describedby")!)!
        .textContent;
    expect(short()).toBe("Sample agent · 4 at once");
    await user.click(button("Models, limits and rules"));
    await user.click(button("Sessions at once: larger"));
    expect(short()).toBe("Sample agent · 5 at once");
  });
});

describe("a directory that comes late", () => {
  test("the form stays busy until the project and its session are listed", async () => {
    const { user, source, call } = await open();
    const store = source.missions!;
    const { mission } = await friendsSource().missions!.call("missions.get", {
      id: "friends".padEnd(22, "_"),
    });
    const late = { ...mission, id: "late".padEnd(22, "_"), session: "late" };
    vi.spyOn(store, "isComing").mockImplementation((id) => id === late.id);
    call.mockResolvedValueOnce({ mission: late } as never);
    await user.keyboard("Kites{Enter}");
    expect(button("Creating…")).toBeTruthy();
    const {
      parts: _,
      decisions: __,
      asks: ___,
      ...data
    } = { ...late, parts: 0 } as never as Record<string, unknown>;
    act(() =>
      store.apply([
        {
          kind: "mission",
          id: late.id,
          seq: 1,
          data: { ...data, done: 0, total: 0, needsYou: 0, newDecisions: 0 },
        } as never,
      ]),
    );
    expect(button("Creating…")).toBeTruthy();
    act(() => source.put({ sessions: [session("late", { mission: { id: late.id } })] }));
    await isShown();
    expect(await screen.findByRole("textbox", { name: "Message" })).toBeTruthy();
  });

  test("after a second it goes on, without a page about a missing project", async () => {
    useFastClock();
    const { user, source, call } = await open();
    const id = "late".padEnd(22, "_");
    vi.spyOn(source.missions!, "isComing").mockImplementation((one) => one === id);
    call.mockResolvedValueOnce({ mission: { id, session: "late" } } as never);
    await user.keyboard("Kites{Enter}");
    expect(button("Creating…")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), { timeout: 3000 });
    expect(currentView(getHistory())).toMatchObject({ kind: "mission", id });
    expect(screen.queryByText(/This project is not here|Loading the chat/)).toBeNull();
  });
});

describe("the look", () => {
  test("it follows the name until something is picked", async () => {
    const { user, made } = await open();
    await user.keyboard("Tea");
    expect(picture().classList).toContain("lucide-coffee");
    await user.keyboard("{Backspace>3/}Boats");
    expect(picture().classList).toContain("lucide-sailboat");
    await user.click(button("Icon and colour"));
    await user.click(looks().getByRole("button", { name: "Red" }));
    await user.keyboard("{Escape}");
    await user.clear(name());
    expect(picture().classList).toContain("lucide-sailboat");
    await user.type(name(), "Tea{Enter}");
    await isShown();
    expect(made()).toMatchObject([{ icon: "⛵\uFE0E", color: "red" }]);
  });

  test("Reset stops it too", async () => {
    const { user, made } = await open();
    await user.keyboard("Tea");
    await user.click(button("Icon and colour"));
    await user.click(looks().getByRole("button", { name: "Reset" }));
    await user.keyboard("{Escape}");
    await user.type(name(), " garden{Enter}");
    await isShown();
    expect(made()[0]).toMatchObject({ title: "Tea garden", icon: "" });
    expect(made()[0]).not.toHaveProperty("color");
  });

  const names = () =>
    within(looks().getByRole("group", { name: "Icons" }))
      .queryAllByRole("button")
      .map((one) => one.ariaLabel);

  test("a search finds icons, and Enter takes the first without sending the form", async () => {
    const { user, made } = await open();
    await user.click(button("Icon and colour"));
    await waitFor(() =>
      expect(focused()).toBe(looks().getByRole("textbox", { name: "Search icons" })),
    );
    expect(names().slice(0, 2)).toEqual(["The picture of all projects", "Folder"]);
    await user.keyboard("{Enter}");
    expect(picture().classList).toContain("lucide-waypoints");
    await user.keyboard("time");
    expect(names()).toEqual(["Clock", "Timer", "Alarm clock"]);
    await user.keyboard("{Enter}");
    expect(picture().classList).toContain("lucide-clock");
    expect(looks().getByRole("button", { name: "Clock" }).ariaPressed).toBe("true");
    await user.keyboard("{Control>}a{/Control}zzz{Enter}");
    expect(names()).toEqual([]);
    expect(looks().getByRole("status").textContent).toMatch(/^No icon has that name/);
    expect(picture().classList).toContain("lucide-clock");
    expect(made()).toEqual([]);
  });

  test("the grid is one stop of Tab and the arrow keys move in it", async () => {
    const { user } = await open();
    await user.click(button("Icon and colour"));
    const at = () => focused()?.getAttribute("aria-label");
    await waitFor(() => expect(at()).toBe("Search icons"));
    await user.keyboard("{ArrowDown}");
    expect(at()).toBe("The picture of all projects");
    await user.keyboard("{ArrowRight}");
    expect(at()).toBe("Folder");
    await user.keyboard("{ArrowDown}");
    expect(at()).toBe(names()[9]);
    await user.keyboard("{End}");
    expect(at()).toBe("Dish");
    await user.keyboard("{Home}{ArrowRight}{Enter}");
    expect(picture().classList).toContain("lucide-folder");
    await user.keyboard("{Tab}");
    expect(at()).toBe("None");
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(at()).toBe("Folder");
    await user.keyboard("{ArrowUp}");
    expect(at()).toBe("Search icons");
  });

  test("the icons take the chosen colour, and choosing closes nothing", async () => {
    const { user } = await open();
    await user.click(button("Icon and colour"));
    const drawn = () => looks().getByRole("button", { name: "Cup" }).querySelector("svg")!;
    expect(drawn().style.color).toBe("");
    await user.click(looks().getByRole("button", { name: "Teal" }));
    expect(drawn().style.color).toBe("var(--look-teal)");
    await user.click(looks().getByRole("button", { name: "Cup" }));
    expect(looks().getByRole("button", { name: "Cup" }).ariaPressed).toBe("true");
  });

  test("an emoji of one's own is kept as it is", async () => {
    const { user, made } = await open();
    await user.keyboard("Tea");
    await user.click(button("Icon and colour"));
    await user.type(looks().getByRole("textbox", { name: "Search icons" }), "👩‍🚀");
    expect(names()).toEqual(["👩‍🚀, your own emoji"]);
    await user.keyboard("{Enter}");
    expect(picture().textContent).toBe("👩‍🚀");
    await user.clear(looks().getByRole("textbox", { name: "Search icons" }));
    expect(names().slice(0, 3)).toEqual([
      "The picture of all projects",
      "👩‍🚀, your own emoji",
      "Folder",
    ]);
    await user.keyboard("{Escape}");
    await user.click(button("Create project"));
    await isShown();
    expect(made()).toMatchObject([{ icon: "👩‍🚀" }]);
  });
});

describe("the examples of a goal", () => {
  const example = () => dialog("New project").querySelector("[data-example]")?.textContent;
  const pass = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  async function openHeld() {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const app = renderApp({ source: empty() });
    fireEvent.click(screen.getByRole("button", { name: "Projects" }));
    fireEvent.click(screen.getByRole("button", { name: "New project" }));
    await pass(50);
    return app;
  }

  test("they take turns once and then the first stays", async () => {
    await openHeld();
    const seen = [example()];
    for (let turn = 0; turn < 5; turn++) {
      await pass(4000);
      seen.push(example());
    }
    expect(new Set(seen).size).toBe(3);
    expect(seen.slice(3)).toEqual([seen[0], seen[0], seen[0]]);
    expect(goal().ariaLabel ?? goal().labels[0]!.textContent).toBe("Goal");
    expect(dialog("New project").querySelector("[data-example]")!.ariaHidden).toBe("true");
  });

  test("they stop for good once something is typed", async () => {
    await openHeld();
    const first = example();
    fireEvent.change(goal(), { target: { value: "S" } });
    expect(example()).toBeUndefined();
    fireEvent.change(goal(), { target: { value: "" } });
    await pass(4100);
    expect(example()).toBe(first);
  });

  test("only the first shows with reduced motion", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("reduced-motion"),
      addEventListener() {},
      removeEventListener() {},
    }));
    onTestFinished(() => void vi.unstubAllGlobals());
    await openHeld();
    const first = example();
    await pass(4100);
    expect(example()).toBe(first);
  });
});

describe("closing", () => {
  const ways = {
    Escape: ({ user }: App) => user.keyboard("{Escape}"),
    Cancel: ({ user }: App) => user.click(button("Cancel")),
    "the close button": ({ user }: App) => user.click(button("Close")),
    "a press outside": ({ user }: App) => user.click(document.querySelector(".bg-backdrop")!),
  };
  const question = () => screen.queryByRole("dialog", { name: "Discard this project?" });

  test.each(Object.entries(ways))("%s asks only when something was given", async (_, leave) => {
    const app = await open();
    await app.user.keyboard("Kites{Backspace>5/}");
    await leave(app);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await app.begin();
    expect(name().value).toBe("");
    await app.user.keyboard("Kites");
    name().setSelectionRange(2, 2);
    await leave(app);
    const asked = within(await screen.findByRole("dialog", { name: "Discard this project?" }));
    await waitFor(() =>
      expect(focused()).toBe(asked.getByRole("button", { name: "Keep editing" })),
    );
    await app.user.keyboard("{Escape}");
    await waitFor(() => expect(question()).toBeNull());
    expect(name().value).toBe("Kites");
    expect(name().selectionStart).toBe(2);
    await leave(app);
    await app.user.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await app.begin();
    expect(name().value).toBe("");
  });

  test("the question has a backdrop of its own over the form, until Keep editing", async () => {
    const { user } = await open();
    const under = dialog("New project");
    await user.keyboard("Kites{Escape}");
    const asked = await screen.findByRole("dialog", { name: "Discard this project?" });
    const backdrops = () => [...document.querySelectorAll(".bg-backdrop")];
    const follows = (one: Element, other: Element) =>
      one.compareDocumentPosition(other) === Node.DOCUMENT_POSITION_FOLLOWING;
    expect(backdrops()).toHaveLength(2);
    expect(follows(under, backdrops()[1]!)).toBe(true);
    expect(follows(backdrops()[1]!, asked)).toBe(true);
    await user.click(within(asked).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(backdrops()).toHaveLength(1));
    await user.keyboard("{Escape}");
    await screen.findByRole("dialog", { name: "Discard this project?" });
    await user.click(backdrops()[1]!);
    await waitFor(() => expect(question()).toBeNull());
    expect(name().value).toBe("Kites");
  });

  test("the button that opened the form gets the focus back", async () => {
    const { user } = await open();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(focused()).toBe(screen.getByRole("button", { name: "New project" })),
    );
  });

  test("Keep editing gives the focus and the caret back", async () => {
    const { user } = await open();
    await user.keyboard("Kites{ArrowLeft>2/}{Escape}");
    await user.click(await screen.findByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(focused()).toBe(name()));
    expect(name().selectionStart).toBe(3);
  });

  test("a look picked by hand counts, and one that followed the name does not", async () => {
    const { user } = await open();
    await user.keyboard("Tea{Backspace>3/}");
    await user.click(button("Icon and colour"));
    await user.click(looks().getByRole("button", { name: "Teal" }));
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Icon and colour" })).toBeNull(),
    );
    await user.click(button("Cancel"));
    expect(question()).toBeTruthy();
  });

  test.each(["Sessions at once: larger", "a rule"])("%s counts", async (what) => {
    const { user } = await open();
    await user.click(button("Models, limits and rules"));
    if (what === "a rule") await user.type(form().getByRole("textbox", { name: "Rules" }), "!");
    else await user.click(button(what));
    await user.click(button("Cancel"));
    expect(question()).toBeTruthy();
  });

  test("Escape closes one layer at a time", async () => {
    const { user } = await open();
    const layers = () => screen.queryAllByRole("dialog").length;
    await user.keyboard("Kites");
    await user.click(button("Icon and colour"));
    expect(layers()).toBe(2);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(layers()).toBe(1));
    await user.click(plus());
    await screen.findByRole("menu");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(layers()).toBe(1);
    expect(question()).toBeNull();
    await user.click(name());
    await user.keyboard("{Escape}");
    expect(question()).toBeTruthy();
  });
});

const menuEntry = (label: string) =>
  screen.findByRole("menuitem", { name: (name) => name.startsWith(label) });
const list = (label: string) => screen.findByRole("dialog", { name: label });

async function openChoice({ user }: Pick<App, "user">, kind: "Folder" | "Repository") {
  await user.click(plus());
  await user.click(await menuEntry(kind));
  const agree = screen.queryByRole("button", { name: "Choose" });
  if (agree) await user.click(agree);
  return within(await list(kind === "Folder" ? "Add a folder" : "Add a repository"));
}

async function addFolder(app: Pick<App, "user">, label: string) {
  const choice = await openChoice(app, "Folder");
  await app.user.click(choice.getByRole("button", { name: label }));
}

const rows = () =>
  form()
    .queryAllByRole("button", { name: /^Take out / })
    .map((one) => one.ariaLabel!.slice("Take out ".length));

describe("the context", () => {
  test("says what a folder means first, where Enter changes nothing", async () => {
    const { user } = await open();
    await user.click(plus());
    await user.click(await menuEntry("Folder"));
    const step = within(
      await screen.findByRole("dialog", { name: "Let this project use a folder?" }),
    );
    await waitFor(() => expect(focused()).toBe(step.getByRole("button", { name: "Cancel" })));
    await user.keyboard("{Enter}");
    expect(screen.queryAllByRole("dialog")).toHaveLength(1);
    await waitFor(() => expect(focused()).toBe(plus()));
    await addFolder({ user }, "whale");
    expect(rows()).toEqual(["whale"]);
    await user.click(plus());
    await user.click(await menuEntry("Folder"));
    const choice = within(await list("Add a folder"));
    expect(choice.queryByRole("button", { name: "whale" })).toBeNull();
  });

  test("a folder is found by its name, added with Enter and taken out again", async () => {
    const { user, made } = await open();
    await user.keyboard("Kites");
    const choice = await openChoice({ user }, "Folder");
    await waitFor(() =>
      expect(focused()).toBe(choice.getByRole("textbox", { name: "Search folders" })),
    );
    await user.keyboard("webs{Enter}");
    expect(rows()).toEqual(["website"]);
    expect(made()).toEqual([]);
    await user.click(button("Take out website"));
    expect(rows()).toEqual([]);
    expect(form().getByText(/^Drop files or folders here/)).toBeTruthy();
  });

  test("a new folder joins the form, and the folder of a new session stays", async () => {
    const source = createMockSource({
      projects: [trusted("p1", "whale")],
      sessions: [session("mine")],
      folders: {
        home: "/home/u",
        root: folder({
          home: folder({ u: folder({ code: folder({ atlas: folder({ "CLAUDE.md": file() }) }) }) }),
        }),
      },
    });
    const app = await open(source);
    selectTarget("local", "p1");
    await app.user.keyboard("Kites");
    const choice = await openChoice(app, "Folder");
    await app.user.click(choice.getByRole("button", { name: /^Find, make or clone/ }));
    const add = within(await list("Add folder"));
    await app.user.click(await add.findByRole("button", { name: /^atlas/ }));
    await app.user.click(await add.findByRole("button", { name: /^Trust/ }));
    await waitFor(() => expect(rows()).toEqual(["atlas"]));
    expect(screen.queryAllByRole("dialog")).toHaveLength(1);
    expect(name().value).toBe("Kites");
    expect(getMemory().project).toBe("p1");
  });

  test("Escape in the dialog for a folder leaves the form alone", async () => {
    const app = await open();
    await app.user.keyboard("Kites");
    const choice = await openChoice(app, "Folder");
    await app.user.click(choice.getByRole("button", { name: /^Find, make or clone/ }));
    await list("Add folder");
    await app.user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryAllByRole("dialog")).toHaveLength(1));
    expect(name().value).toBe("Kites");
  });

  const repository = (label: string, description = "") => {
    const [owner, one] = label.split("/") as [string, string];
    return { owner, name: one, private: false, description };
  };
  const ofGitHub = { repositories: [repository("ada/engine"), repository("ada/whale")] };

  test("a repository is cloned into the form, which waits for it", async () => {
    useFastClock();
    const app = await open(
      empty({
        repositories: { ...ofGitHub, projects: [{ project: "p1", owner: "ada", name: "whale" }] },
      }),
    );
    selectTarget("local", "p2");
    await app.user.keyboard("Kites");
    const choice = await openChoice(app, "Repository");
    await app.user.click(await choice.findByRole("button", { name: "ada/whale" }));
    expect(rows()).toEqual(["whale"]);
    const again = await openChoice(app, "Repository");
    expect(again.getByRole("button", { name: "ada/whale" })).toHaveProperty("disabled", true);
    await app.user.click(again.getByRole("button", { name: "ada/engine" }));
    await waitFor(() => expect(rows()).toEqual(["whale", "ada/engine"]));
    await app.user.click(button("Create project"));
    const waiting = form().getByRole("listitem", { name: "ada/engine" });
    expect(within(waiting).getByRole("alert").textContent).toMatch(/^Wait until it is here/);
    expect(app.made()).toEqual([]);
    await waitFor(() => expect(rows()).toEqual(["whale", "engine"]), { timeout: 6000 });
    expect(getMemory().project).toBe("p2");
    await app.user.click(button("Create project"));
    await isShown();
    expect(app.made()).toMatchObject([{ folders: ["p1", expect.any(String)] }]);
  });

  test("taking out a repository does not stop its clone, and cancelling it takes it out", async () => {
    const app = await open(empty({ repositories: { repositories: [repository("ada/wait")] } }));
    const choice = await openChoice(app, "Repository");
    await app.user.click(await choice.findByRole("button", { name: "ada/wait" }));
    await app.user.click(await form().findByRole("button", { name: "Take out ada/wait" }));
    expect(rows()).toEqual([]);
    expect(app.source.getClones().clones).toMatchObject([{ state: "running" }]);
  });

  test("a clone that fails says why and can be tried again", async () => {
    useFastClock();
    const app = await open(
      empty({ repositories: { repositories: [repository("ada/failed-add")] } }),
    );
    const choice = await openChoice(app, "Repository");
    await app.user.click(await choice.findByRole("button", { name: "ada/failed-add" }));
    const failure = /The clone could not be added/;
    expect(await form().findByText(failure, {}, { timeout: 6000 })).toBeTruthy();
    await app.user.click(button(/^Try again/));
    await waitFor(() => expect(form().queryByText(failure)).toBeNull());
    expect(rows()).toEqual(["ada/failed-add"]);
    const row = within(form().getByRole("listitem", { name: "ada/failed-add" }));
    await app.user.click(row.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(rows()).toEqual([]));
  });

  test("a cloned repository asks for trust in its row before it joins", async () => {
    useFastClock();
    const source = empty({ repositories: ofGitHub });
    vi.spyOn(source, "holdsSomethingToTrust").mockResolvedValue({ ok: true, value: true });
    const app = await open(source);
    const choice = await openChoice(app, "Repository");
    await app.user.click(await choice.findByRole("button", { name: "ada/engine" }));
    expect(await form().findByText("Trust ada/engine?", {}, { timeout: 6000 })).toBeTruthy();
    expect(screen.queryAllByRole("dialog")).toHaveLength(1);
    await app.user.click(button(/^Trust/));
    await waitFor(() => expect(rows()).toEqual(["engine"]));
  });

  test("the list can be read anew, and says when nothing is found", async () => {
    const source = empty({ repositories: ofGitHub });
    const read = vi.spyOn(source, "listRepositories");
    const app = await open(source);
    const choice = await openChoice(app, "Repository");
    await choice.findByRole("button", { name: "ada/engine" });
    const before = read.mock.calls.length;
    await app.user.click(choice.getByRole("button", { name: "Read the list again" }));
    await waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(before));
    await app.user.type(choice.getByRole("textbox"), "zzz");
    expect(await choice.findByText("No repository of yours has that name.")).toBeTruthy();
  });

  test("a computer without access to GitHub offers its way to sign in", async () => {
    const app = await open(empty({ repositories: { account: "signed-out" } }));
    const choice = await openChoice(app, "Repository");
    expect(await choice.findByText(/gh auth login/)).toBeTruthy();
  });
});

describe("sessions", () => {
  const now = Date.now();
  const daysAgo = (days: number) => now - days * 24 * 60 * 60_000;
  const withSessions = (more: ReturnType<typeof session>[] = []) =>
    createMockSource({
      projects: [trusted("p1", "whale"), trusted("p2", "website")],
      sessions: [
        session("tidy", { title: "Tidy the settings page", lastActivity: daysAgo(40) }),
        session("menu", {
          title: "A menú for the café",
          project: "p2",
          mode: "auto",
          lastActivity: daysAgo(1),
        }),
        session("badges", { title: "Order the badges", lastActivity: daysAgo(3) }),
        session("gone", { title: "Archived", archivedAt: now }),
        session("packing", {
          title: "On the way",
          move: {
            step: "packing",
            bytes: 0,
            total: 1000,
            computer: "00000000-0000-4000-8000-000000000001",
            name: "Laptop",
          },
        }),
        ...more,
      ],
    });
  const chooser = () => within(dialog("Add sessions"));
  const field = () => chooser().getByRole<HTMLInputElement>("textbox", { name: "Search sessions" });
  const shown = () =>
    chooser()
      .queryAllByRole("listitem")
      .map((one) => one.textContent);
  const box = (label: string) => chooser().getByRole("checkbox", { name: label });
  const sessionsEntry = () => screen.queryByRole("menuitem", { name: /^Sessions/ });

  async function openChooser(user: App["user"]) {
    await user.click(plus());
    await user.click(await screen.findByRole("menuitem", { name: /^Sessions/ }));
    await waitFor(() => expect(focused()).toBe(field()));
  }

  async function choose(user: App["user"], ...titles: string[]) {
    await openChooser(user);
    for (const title of titles) await user.click(box(title));
    await user.click(chooser().getByRole("button", { name: `Add ${titles.length}` }));
    await waitFor(() => expect(focused()).toBe(plus()));
  }

  const isChat = async () => {
    const message = await screen.findByRole("textbox", { name: "Message" });
    await waitFor(() => expect(focused()).toBe(message));
  };
  const missionOf = (source: Source, id: string) =>
    source.getState()!.sessions.find((one) => one.id === id)!.mission;

  test("the entry is last, and only for a computer that can move one, also while it is away", async () => {
    const source = withSessions();
    const { user } = await open(source);
    await user.click(plus());
    await waitFor(() => expect(sessionsEntry()).toBeTruthy());
    const entries = screen.getAllByRole("menuitem");
    expect(entries.at(-1)!.textContent).toBe("SessionsThey move in as threads.");
    away(source);
    expect(sessionsEntry()).toBeTruthy();
    features(source, missionNamesFeature);
    await waitFor(() => expect(sessionsEntry()).toBeNull());
    features(source, missionNamesFeature, missionMovesFeature);
    await waitFor(() => expect(sessionsEntry()).toBeTruthy());
    act(() => source.put({ sessions: [session("tidy", { archivedAt: now })] }));
    act(() => source.put({ sessions: [session("menu", { archivedAt: now })] }));
    expect(sessionsEntry()).toBeTruthy();
    act(() => source.put({ sessions: [session("badges", { archivedAt: now })] }));
    await waitFor(() => expect(sessionsEntry()).toBeNull());
  });

  test("they are found by title and folder, and ticks stay while the search changes", async () => {
    const { user, made } = await open(withSessions());
    await openChooser(user);
    expect(shown()).toEqual([
      expect.stringMatching(/^A menú for the caféwebsite · yesterday$/),
      expect.stringMatching(/^Order the badgeswhale · 3 days ago$/),
      expect.stringMatching(/^Tidy the settings pagewhale · \d+ [A-Z]/),
    ]);
    const add = () => chooser().getByRole<HTMLButtonElement>("button", { name: /^Add/ });
    expect([add().textContent, add().disabled]).toEqual(["Add", true]);
    await user.keyboard("menu for the CAFE");
    expect(shown()).toHaveLength(1);
    await user.click(box("A menú for the café"));
    await user.click(chooser().getByRole("button", { name: "Clear the search" }));
    expect([focused(), field().value]).toEqual([field(), ""]);
    expect(chooser().queryByRole("button", { name: "Clear the search" })).toBeNull();
    await user.keyboard("whale");
    expect(shown()).toHaveLength(2);
    expect(add().textContent).toBe("Add 1");
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(focused()).toBe(box("Order the badges")));
    await user.keyboard(" ");
    expect(add().textContent).toBe("Add 2");
    await user.type(field(), " song");
    expect(chooser().getByRole("status").textContent).toBe("No session is called “whale song”.");
    await user.click(add());
    expect(rows()).toEqual(["A menú for the café", "Order the badges"]);
    await waitFor(() => expect(focused()).toBe(plus()));
    await openChooser(user);
    expect(shown()).toHaveLength(1);
    await user.click(box("Tidy the settings page"));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(focused()).toBe(plus()));
    expect(rows()).toEqual(["A menú for the café", "Order the badges"]);
    await user.click(button("Take out Order the badges"));
    expect(rows()).toEqual(["A menú for the café"]);
    expect(made()).toEqual([]);
  });

  test("a thousand sessions draw a few rows, and the keys reach the last one", async () => {
    const many = Array.from({ length: 1000 }, (_, index) =>
      session(`many-${index}`, { title: `Number ${index}`, lastActivity: daysAgo(50 + index) }),
    );
    const { user } = await open(withSessions(many));
    await openChooser(user);
    expect(shown().length).toBeLessThan(25);
    await user.keyboard("{ArrowDown}{End}");
    await waitFor(() => expect(focused()).toBe(box("Number 999")));
    expect(shown().length).toBeLessThan(25);
    await user.keyboard("{ArrowUp}");
    await waitFor(() => expect(focused()).toBe(box("Number 998")));
    await user.keyboard("{Home}{ArrowUp}");
    await waitFor(() => expect(focused()).toBe(field()));
  });

  test("they count as something to lose", async () => {
    const { user } = await open(withSessions());
    await choose(user, "Order the badges");
    await user.keyboard("{Escape}");
    expect(await screen.findByRole("dialog", { name: "Discard this project?" })).toBeTruthy();
  });

  test("another computer takes them out of the form", async () => {
    const serverId = "22222222-0000-4000-8000-000000000000";
    const machines = fakeMachines([
      localSummary(),
      sshSummary(forgeId, "Forge", undefined, { serverId }),
    ]);
    const store = createMachinesStore(machines.part);
    const [here, there] = [withSessions(), withSessions()];
    const { mergedSource } = await loadMergedSource();
    const source = mergedSource(store, (row) => (row.id === forgeId ? there : here));
    const stop = store.start();
    onTestFinished(() => {
      stop();
      source.close();
    });
    const { user } = renderApp({ source: source.root });
    await machinesConnected(source.root, 2);
    await user.click(screen.getByRole("button", { name: "Projects" }));
    await user.click(await screen.findByRole("button", { name: "New project" }));
    await screen.findByRole("dialog", { name: "New project" });
    await user.keyboard("Kites");
    await choose(user, "Order the badges");
    expect(rows()).toEqual(["Order the badges"]);
    await user.click(form().getByRole("combobox", { name: "Computer" }));
    await user.click(await screen.findByRole("option", { name: "Forge" }));
    expect(rows()).toEqual([]);
    await choose(user, "Tidy the settings page");
    await user.click(button("Create project"));
    await isShown();
    await waitFor(() => expect(missionOf(there, "tidy")).toBeTruthy());
    expect([missionOf(there, "badges"), missionOf(here, "tidy")]).toEqual([undefined, undefined]);
  });

  test("they move in one after the other, also when the person leaves the page", async () => {
    const source = withSessions();
    const real = source.missions!.call;
    const { user, call } = await open(source);
    const answers: (() => void)[] = [];
    call.mockImplementation((async (method: never, params: never) => {
      if (method === "missions.addSession") await new Promise<void>((go) => answers.push(go));
      return real.call(source.missions, method, params as never);
    }) as never);
    const moves = () => call.mock.calls.filter(([method]) => method === "missions.addSession");
    await user.keyboard("Kites");
    await choose(user, "Tidy the settings page", "Order the badges");
    await user.click(button("Create project"));
    await isShown();
    await isChat();
    expect(screen.getByText("Moving 1 of 2 sessions…")).toBeTruthy();
    expect(moves()).toHaveLength(1);
    act(() => showView({ kind: "session", id: "menu" }));
    expect(screen.queryByText("Moving 1 of 2 sessions…")).toBeNull();
    await act(async () => answers.shift()!());
    await waitFor(() => expect(moves()).toHaveLength(2));
    await act(async () => answers.shift()!());
    await waitFor(() => expect(missionOf(source, "badges")).toBeTruthy());
    expect(missionOf(source, "tidy")!.id).toBe(missionOf(source, "badges")!.id);
  });

  test("one that fails stops no other, and Try again moves only that one", async () => {
    const source = withSessions();
    const real = source.missions!.call;
    const { user, call } = await open(source);
    let isRefused = true;
    call.mockImplementation((async (method: never, params: { session?: string }) => {
      if (method === "missions.addSession" && params.session === "badges" && isRefused)
        throw new MissionError("This computer has no space left.", "storage_full");
      return real.call(source.missions, method, params as never);
    }) as never);
    await user.keyboard("Kites");
    await choose(user, "Order the badges", "Tidy the settings page", "A menú for the café");
    await user.click(button("Create project"));
    await isShown();
    const failed = async () =>
      within(await screen.findByRole("group", { name: "Sessions that did not move" }));
    expect((await failed()).getByRole("alert").textContent).toBe(
      "Not moved: “Order the badges”. This computer has no space left.",
    );
    expect(missionOf(source, "tidy")).toBeTruthy();
    await isChat();
    isRefused = false;
    await user.click((await failed()).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(missionOf(source, "badges")).toBeTruthy());
    expect(screen.queryByRole("group", { name: "Sessions that did not move" })).toBeNull();
    await isChat();
  });

  test("every failed session is named even when many have the same reason", async () => {
    const titles = Array.from({ length: 6 }, (_, index) => `New design ${index + 1}`);
    const source = withSessions(
      titles.map((title, index) => session(`design-${index}`, { title, lastActivity: now })),
    );
    const real = source.missions!.call;
    const { user, call } = await open(source);
    call.mockImplementation((async (method: never, params: never) => {
      if (method === "missions.addSession")
        throw new MissionError("This computer has no space left.", "storage_full");
      return real.call(source.missions, method, params);
    }) as never);
    await user.keyboard("Designs");
    await choose(user, ...titles);
    await user.click(button("Create project"));
    await isShown();
    const failed = within(await screen.findByRole("group", { name: "Sessions that did not move" }));
    const text = failed.getByRole("alert").textContent;
    for (const title of titles) expect(text).toContain(title);
    expect(text).toContain("This computer has no space left.");
    await user.click(failed.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("group", { name: "Sessions that did not move" })).toBeNull();
    await isChat();
  });

  test("those that may do more move only after a press on their button", async () => {
    const source = withSessions([
      session("sound", { title: "Fix the sound", mode: "auto", lastActivity: daysAgo(2) }),
    ]);
    const real = source.missions!.call;
    const { user, call } = await open(source);
    call.mockImplementation((async (method: never, params: { lowerMode?: boolean }) => {
      if (method === "missions.addSession" && !params.lowerMode)
        throw new MissionError(
          "This session may do more than the project allows.",
          "mode_too_high",
        );
      return real.call(source.missions, method, params as never);
    }) as never);
    await user.keyboard("Kites");
    await choose(user, "A menú for the café", "Fix the sound");
    await user.click(button("Create project"));
    await isShown();
    const group = async () =>
      within(
        await screen.findByRole("group", { name: "Sessions that may do more than the project" }),
      );
    expect((await group()).getByRole("alert").textContent).toContain(
      "they may do more than the project allows: “A menú for the café”, “Fix the sound”.",
    );
    const lowered = () =>
      call.mock.calls.filter(([, params]) => "lowerMode" in params && params.lowerMode);
    expect(lowered()).toHaveLength(0);
    await user.click((await group()).getByRole("button", { name: "Move and lower them" }));
    await waitFor(() => expect(missionOf(source, "sound")).toBeTruthy());
    expect(missionOf(source, "menu")).toBeTruthy();
    expect(lowered()).toHaveLength(2);
    expect(screen.queryByRole("group", { name: /may do more/ })).toBeNull();
  });

  test("when no project was made, nothing moves and they are still in the form", async () => {
    const source = withSessions();
    const { user, call } = await open(source);
    await user.keyboard("Kites");
    await choose(user, "Order the badges");
    call.mockRejectedValueOnce(new Error("The disk is full."));
    await user.click(button("Create project"));
    expect((await form().findByRole("alert")).textContent).toBe("The disk is full.");
    expect(rows()).toEqual(["Order the badges"]);
    expect(call.mock.calls.map(([method]) => method)).not.toContain("missions.addSession");
  });
});

describe("an older server", () => {
  test("one without names alone needs a goal and a folder", async () => {
    const source = empty();
    const app = await open(source);
    features(source, missionLooksFeature);
    expect(form().queryByText("(optional)")).toBeNull();
    await app.user.click(button("Create project"));
    for (const problem of [
      "Give the project a name.",
      "Say what the goal is.",
      "Choose a folder to work in.",
    ])
      expect(form().getByText(problem)).toBeTruthy();
    await app.user.keyboard("Kites{Tab}Sell kites.");
    await app.user.click(button("Create project"));
    expect(form().getAllByRole("alert")).toHaveLength(1);
    expect(focused()).toBe(plus());
    await addFolder(app, "website");
    expect(form().queryByRole("alert")).toBeNull();
    expect(app.made()).toEqual([]);
  });

  const context = () => within(form().getByRole("region", { name: /^Context/ }));
  const inContext = () =>
    context()
      .queryAllByRole("listitem")
      .map((one) => one.textContent);

  test("one without names alone gets the only folder by itself, which has no cross", async () => {
    const source = createMockSource({ projects: [trusted("p1", "whale")], sessions: [] });
    const { user, made } = await open(source);
    expect(inContext()).toEqual([]);
    features(source);
    expect(inContext()).toEqual(["whale"]);
    expect(rows()).toEqual([]);

    await openChoice({ user }, "Folder");
    await user.keyboard("{Escape}");
    expect(inContext()).toEqual(["whale"]);
    expect(rows()).toEqual([]);

    await user.type(name(), "Kites");
    await user.type(goal(), "Sell kites.");
    await user.click(button("Create project"));
    await isShown();
    expect(made()).toMatchObject([{ title: "Kites", folders: ["p1"] }]);
  });

  test("a folder that the person added can be taken out, also as the only one", async () => {
    const source = empty();
    const { user } = await open(source);
    features(source);
    await addFolder({ user }, "whale");
    expect(rows()).toEqual(["whale"]);
    act(() => source.remove({ projects: ["p2"] }));
    expect(rows()).toEqual(["whale"]);
    await user.click(form().getByRole("button", { name: "Take out whale" }));
    expect(inContext()).toEqual([]);
    await addFolder({ user }, "whale");
    expect(rows()).toEqual(["whale"]);
  });

  test("one without looks is offered and sent no colour", async () => {
    const source = empty();
    const app = await open(source);
    features(source, missionNamesFeature);
    await app.user.keyboard("Tea");
    await app.user.click(button("Icon and colour"));
    expect(looks().queryByRole("group", { name: "Colour" })).toBeNull();
    await app.user.keyboard("{Escape}");
    await app.user.click(button("Create project"));
    await waitFor(() => expect(app.made()).toHaveLength(1));
    expect(app.made()[0]).toMatchObject({ icon: "☕\uFE0E" });
    expect(app.made()[0]).not.toHaveProperty("color");
  });
});
