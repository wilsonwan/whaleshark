import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { missionsFeature, missionLooksFeature, missionNamesFeature } from "@whaleshark/protocol";
import { getMemory, selectTarget } from "../new-session";
import { currentView, file, folder, getHistory, type MockOptions, renderApp } from "../test/app";
import { useFastClock } from "../test/fast-clock";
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

const menuEntry = (label: string) => screen.findByRole("menuitem", { name: label });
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
    expect(
      form().getByText("Folders and repositories help the agents to know the subject."),
    ).toBeTruthy();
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
