import { handledShortcut } from "../test/keys";
import { openSettings } from "../shell";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { useFastClock } from "../test/fast-clock";
import type { Entity, FavoriteModel } from "@whaleshark/protocol";
import { createServerSource } from "../sessions/server-source";
import { connectedState, fakeServer, flush, machine, result } from "../test/server";
import {
  browserKey,
  fullText,
  readBrowserFavorites,
  refusedText,
  unansweredText,
} from "./favorites";
import { deferred } from "../test/agents";
import { renderApp } from "../test/app";
import {
  closePicker,
  effortButton,
  openModes,
  chooseModel,
  openPicker,
  picker,
} from "../test/composer-picker";
import { project, session } from "../test/sessions";
import { showView } from "../history/history";
import { createMockSource, sampleSettings } from "../sessions/mock";
import {
  type Session,
  failed,
  noCapabilities,
  ok,
  SourceProvider,
  type Agent,
  type Model,
  type Outcome,
} from "../sessions";
import { AgentLine, useStartingAgent } from "../missions";
import { TooltipProvider } from "../ui/Tooltip";

beforeEach(useFastClock);

async function openAgents(piName = "Large") {
  const agents: Agent[] = ["codex", "pi", "antigravity"].map((id) => ({
    id,
    name: id,
    state: "ready",
    version: null,
    message: null,
    modes: [
      { mode: "ask", enforcedBy: "agent" },
      { mode: "auto", enforcedBy: "agent" },
    ],
    capabilities: { ...noCapabilities, models: true },
  }));
  const model = {
    id: "large",
    name: "Large",
    description: null,
    isDefault: true,
    levels: [{ id: "high", name: "High" }],
  };
  const source = createMockSource(
    { projects: [project("p1", "alpha")], sessions: [] },
    {
      agents,
      models: {
        codex: [
          { ...model, fast: true },
          { ...model, id: "small", name: "Small", isDefault: false },
        ],
        pi: [{ ...model, name: piName }],
      },
    },
  );
  const start = vi.spyOn(source, "startSession");
  const { user } = renderApp({ source });
  const button = (name: string) => screen.getByRole("button", { name });
  await user.click(await screen.findByRole("button", { name: /Agent and model, codex Large/ }));
  return { user, start, button };
}

test("agents stand in order, a search finds models, and Fast mode shows only for a model that has it", async () => {
  const { user, button } = await openAgents();
  expect(screen.getAllByRole("button", { name: /^(antigravity|codex|pi)$/ })).toEqual([
    button("antigravity"),
    button("codex"),
    button("pi"),
  ]);
  await chooseModel(user, "Small");
  await user.click(effortButton()!);
  expect(screen.queryByRole("button", { name: "Fast mode" })).toBeNull();
  await chooseModel(user, "Large Default");
  await openPicker(user);
  await user.click(effortButton()!);
  expect(button("Fast mode")).toBeTruthy();
  await openPicker(user);
  await user.type(screen.getByRole("searchbox"), "large");
  expect(screen.queryByRole("button", { name: "Small" })).toBeNull();
});

test("a renamed custom model keeps its star and shows its new name in both lists", async () => {
  const preferences = (name: string) => ({ "sample-ready": { added: [{ id: "mine", name }] } });
  const source = createMockSource({
    projects: [project("p1", "alpha")],
    sessions: [],
    settings: { ...sampleSettings, agentPreferences: preferences("Dawn") },
  });
  const { user } = renderApp({ source });
  await screen.findByRole("button", { name: /^Agent and model, Sample agent/ });
  const popup = await openPicker(user);
  await user.click(await popup.findByRole("button", { name: "Favorite Dawn" }));
  await closePicker(user);
  await act(async () => {
    await source.updateSettings({ agentPreferences: preferences("Dusk") });
  });
  const reopened = await openPicker(user);
  const checkStar = () => {
    expect(reopened.getByRole("button", { name: "Dusk" })).toBeTruthy();
    expect(
      reopened.getByRole("button", { name: "Favorite Dusk" }).getAttribute("aria-pressed"),
    ).toBe("true");
  };
  checkStar();
  await user.click(reopened.getByRole("button", { name: "Sample agent" }));
  checkStar();
});

test("a long favorite keeps the same label and search text when switching agents", async () => {
  const prefix = "a".repeat(80);
  const name = prefix + "suffix";
  localStorage.setItem(browserKey(), JSON.stringify([{ agent: "pi", model: "large", name }]));
  const { user, button } = await openAgents(name);
  async function checkFavorite() {
    expect(button(`Favorite ${prefix}…`).getAttribute("aria-pressed")).toBe("true");
    await user.type(screen.getByRole("searchbox"), "suffix");
    expect(await screen.findByText("No matching models")).toBeTruthy();
  }
  await checkFavorite();
  for (const owner of ["pi", "codex"]) {
    await user.click(button(owner));
    await user.click(button("Favorite models"));
    await checkFavorite();
  }
});

test("a session starts with a favorite model and the chosen effort, speed and permissions", async () => {
  const { user, start, button } = await openAgents();
  await user.click(button("Favorite Large"));
  await user.click(button("pi"));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Fast mode" })).toBeNull());
  await user.click(button("Favorite models"));
  await chooseModel(user, "Large");
  const effort = effortButton()!;
  await user.click(effort);
  effort.focus();
  await user.keyboard("{ArrowRight}");
  expect(effort.textContent).toBe("High");
  await user.click(button("Fast mode"));
  await openModes(user);
  await user.click(await screen.findByRole("button", { name: /^Ask for everything/ }));
  await user.keyboard("{Escape}");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Hello");
  await user.click(button("Send"));
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({
      agent: "codex",
      model: "large",
      thinkingLevel: "high",
      fast: true,
      mode: "ask",
    }),
  );
});

test("Ultracode is a Claude Code session choice", async () => {
  const source = createMockSource(
    { projects: [project("p1", "alpha")], sessions: [] },
    {
      agents: [
        {
          id: "claudecode",
          name: "Claude Code",
          state: "ready",
          version: null,
          message: null,
          modes: [{ mode: "ask", enforcedBy: "agent" }],
          capabilities: { ...noCapabilities, models: true },
        },
      ],
      models: {
        claudecode: [
          { id: "opus", name: "Opus", description: null, isDefault: true, levels: [], fast: true },
        ],
      },
    },
  );
  const start = vi.spyOn(source, "startSession");
  const { user } = renderApp({ source });
  await user.click(await screen.findByRole("button", { name: /Agent and model, Claude Code/ }));
  await user.click(await screen.findByRole("button", { name: "Effort, Fast mode" }));
  const toggle = await screen.findByRole("button", { name: "Ultracode" });
  await user.click(toggle);
  await user.click(await screen.findByRole("button", { name: "Fast mode" }));
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  await user.keyboard("{Escape}");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Hello");
  await user.keyboard("{Control>},{/Control}");
  await screen.findByRole("group", { name: "General" });
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({ agent: "claudecode", ultracode: true, fast: true }),
  );
});

const claude: Agent = {
  id: "claudecode",
  name: "Claude Code",
  state: "ready",
  version: null,
  message: null,
  modes: [{ mode: "ask", enforcedBy: "agent" }],
  capabilities: { ...noCapabilities, models: true },
};
const levels = [
  { id: "low", name: "Low" },
  { id: "high", name: "High" },
];
const opus: Model = { id: "opus", name: "Opus", description: null, isDefault: true, levels };
const sonnet: Model = { ...opus, id: "sonnet", name: "Sonnet", isDefault: false };

function claudeApp(models: Model[], stored?: Pick<Session, "model" | "thinkingLevel">) {
  const source = createMockSource(
    {
      projects: [project("p1", "alpha")],
      sessions: stored
        ? [session("a", { state: "done", agent: "claudecode", mode: "ask", ...stored })]
        : [],
    },
    { agents: [claude], models: { claudecode: models } },
  );
  return {
    start: vi.spyOn(source, "startSession"),
    setModel: vi.spyOn(source, "setModel"),
    ...renderApp({ source }),
  };
}

test.each([false, true])(
  "Pi exposes speed independently of effort only when offered (%s)",
  async (fast) => {
    const source = createMockSource(
      {
        projects: [project("p1")],
        sessions: [session("a", { agent: "pi", model: "large", thinkingLevel: "high" })],
      },
      {
        agents: [{ ...claude, id: "pi", name: "Pi" }],
        models: { pi: [{ ...opus, id: "large", name: "Large", fast }] },
      },
    );
    const change = vi.spyOn(source, "setModel");
    const { user } = renderApp({ source });
    act(() => showView({ kind: "session", id: "a" }));
    await user.click(await screen.findByRole("button", { name: "Effort, High" }));
    const button = screen.queryByRole("button", { name: "Fast mode" });
    expect(!!button).toBe(fast);
    if (!fast) return;
    expect(screen.getByText("Faster answers may cost more.")).toBeTruthy();
    await user.click(button!);
    expect(change).toHaveBeenCalledWith("a", "large", "high", undefined, true);
    await user.click(screen.getByRole("button", { name: "Low" }));
    expect(change).toHaveBeenLastCalledWith("a", "large", "low");
  },
);

const modelRows = () =>
  within(screen.getByRole("dialog", { name: "Agent and model" }))
    .getAllByRole("button", { name: /^(Agent's default|Opus|Sonnet|default)( Default)?$/ })
    .map(
      (row) => row.textContent.trim() + (row.getAttribute("aria-pressed") === "true" ? " *" : ""),
    );

test("a model without levels or speed keeps Ultracode separate from model search", async () => {
  const { user } = claudeApp([{ ...opus, levels: [] }]);
  await user.click(
    await screen.findByRole("button", { name: /Agent and model, Claude Code Opus/ }),
  );
  const dialog = screen.getByRole("dialog", { name: "Agent and model" });
  expect(within(dialog).queryByText("Ultracode")).toBeNull();
  expect(within(dialog).queryByText("Permissions")).toBeNull();
  expect(effortButton()).toBeNull();
  expect(screen.getByRole("button", { name: "Ultracode" })).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Effort" })).toBeNull();
});

test("an agent that reports no default has one row for it, selected", async () => {
  const { user } = claudeApp([{ ...opus, isDefault: false }, sonnet]);
  await user.click(await screen.findByRole("button", { name: /Agent and model/ }));
  await screen.findByRole("button", { name: "Opus" });
  expect(modelRows()).toEqual(["Agent's default *", "Opus", "Sonnet"]);
  expect(screen.queryByRole("button", { name: "Favorite Agent's default" })).toBeNull();
});

const pickerButton = () => screen.getByRole("button", { name: /^Agent and model, / });

async function openAtEffort(user: ReturnType<typeof claudeApp>["user"]) {
  await user.click(
    await screen.findByRole("button", { name: /Agent and model, Claude Code Opus/ }),
  );
  await user.click(effortButton()!);
  return screen.findByRole("dialog", { name: "Effort" });
}

async function sent({ user, start }: ReturnType<typeof claudeApp>) {
  await user.keyboard("{Escape}");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Hello");
  await user.click(screen.getByRole("button", { name: "Send" }));
  return start.mock.lastCall![0];
}

test("the effort list marks the default level and nothing is sent", async () => {
  const app = claudeApp([{ ...opus, defaultLevel: "high" }, sonnet]);
  const effort = await openAtEffort(app.user);
  expect(within(effort).getByRole("button", { name: "High Default" }).ariaPressed).toBe("true");
  expect(pickerButton().textContent).toBe("Opus");
  expect(effortButton()?.textContent).toBe("High");
  expect(await sent(app)).toMatchObject({ model: null, thinkingLevel: null });
});

const from = (provider: string, ...names: string[]): Model[] =>
  names.map((name) => ({ ...sonnet, id: `${provider}/${name}`, name, provider }));
const expanded = () =>
  within(screen.getByRole("dialog", { name: "Agent and model" }))
    .getAllByRole("button", { name: /, \d+ models?$/ })
    .map((item) => [item.getAttribute("aria-label"), item.getAttribute("aria-expanded")]);
const rowNames = () => [
  ...new Set(
    screen
      .queryAllByRole("button", { name: /^(Step|Flash|Mini)/ })
      .map((item) => item.textContent.trim()),
  ),
];
const many = () => {
  const [step, ...rest] = from("Second", "Step 5", "Step 6", "Step 7");
  return [
    ...from("First", "Step 5", "Flash 1", "Flash 2", "Flash 3"),
    { ...step!, isDefault: true },
    ...rest,
    ...from("Third", "Mini 1", "Mini 2"),
  ];
};

async function openModels(user: ReturnType<typeof claudeApp>["user"]) {
  await user.click(await screen.findByRole("button", { name: /Agent and model, Claude Code ./ }));
  await screen.findByRole("searchbox");
}

test.each(["ArrowDown", "Enter"])("model search leaves %s to the input method", async (key) => {
  const { user, setModel } = claudeApp([opus, sonnet], { model: "opus", thinkingLevel: null });
  act(() => showView({ kind: "session", id: "a" }));
  await openModels(user);
  const search = screen.getByRole("searchbox");
  await user.type(search, "son");
  for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
    fireEvent.keyDown(search, { key, ...init });
    expect(setModel).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(search);
    expect(modelRows()).toEqual(["Sonnet"]);
  }
});

test("Written by arrows visit each model and return through the default to search", async () => {
  const titleWriter = { agent: claude.id, model: null, thinkingLevel: null };
  const source = createMockSource(
    { projects: [], sessions: [], settings: { ...sampleSettings, titleWriter } },
    {
      agents: [{ ...claude, canWriteTitles: true }],
      models: { claudecode: from("Sample", "One", "Two", "Three") },
    },
  );
  const { user } = renderApp({ source });
  act(() => openSettings("sessions"));
  await user.click(await screen.findByRole("button", { name: "Written by, Claude Code" }));
  const dialog = within(screen.getByRole("dialog", { name: "Written by" }));
  const search = await dialog.findByRole("searchbox");
  await user.click(search);
  const rows = ["Agent's own choice", "One", "Two", "Three"].map((name) =>
    dialog.getByRole("button", { name }),
  );
  for (const row of rows) {
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(row);
  }
  for (const row of [rows[2], rows[1], rows[0], search]) {
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(row);
  }
});

test("keys move over headings and open rows, and Enter opens a section and picks a model", async () => {
  const app = claudeApp(many());
  await openModels(app.user);
  const { user } = app;
  const focused = () =>
    document.activeElement!.getAttribute("aria-label") ?? document.activeElement!.textContent;
  await user.click(screen.getByRole("searchbox"));
  await user.keyboard("{ArrowDown}");
  expect(focused()).toBe("Step 5 Default");
  await user.keyboard("{Home}");
  expect(focused()).toBe("First, 4 models");
  await user.keyboard("{ArrowDown}{ArrowDown}");
  expect(focused()).toContain("Step 5");
  await user.keyboard("{End}");
  expect(focused()).toBe("Third, 2 models");
  await user.keyboard("{Enter}{End}");
  expect(focused()).toContain("Mini 2");
  await user.tab();
  expect(focused()).toBe("Favorite Mini 2, Third");
  await user.keyboard("{ArrowUp}");
  expect(focused()).toContain("Mini 1");
  await user.keyboard("{Home}");
  expect(focused()).toBe("First, 4 models");
  await user.keyboard("{ArrowUp}");
  expect(focused()).toBe("Search models");
  await user.keyboard("{ArrowDown}{End}{Enter}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(picker());
  expect(await sent(app)).toMatchObject({ model: "Third/Mini 2" });
});

test("models of several providers are in sections, only the selected model's is open, the button names its provider in its tooltip and name, and a search is one flat list that names and finds the provider, and Enter picks the first", async () => {
  const app = claudeApp(many());
  await openModels(app.user);
  expect(expanded()).toEqual([
    ["First, 4 models", "false"],
    ["Second, 3 models", "true"],
    ["Third, 2 models", "false"],
  ]);
  expect(rowNames()).toEqual(["Step 5 Default", "Step 6", "Step 7"]);
  expect(screen.getByRole("group", { name: "Second, 3 models" })).toBeTruthy();
  expect(pickerButton().textContent).toBe("Step 5");
  expect(pickerButton().getAttribute("aria-label")).toContain("Step 5, Second");
  expect(pickerButton().title).toBe("Step 5 · Second");
  await app.user.type(screen.getByRole("searchbox"), "step 5");
  expect(screen.queryByRole("group", { name: /models?$/ })).toBeNull();
  expect(rowNames()).toEqual(["Step 5 First", "Step 5 Second Default"]);
  await app.user.clear(screen.getByRole("searchbox"));
  await app.user.type(screen.getByRole("searchbox"), "third");
  handledShortcut(screen.getByRole("searchbox"), "Enter", { ctrlKey: true, shiftKey: true });
  expect(rowNames()).toEqual(["Mini 1 Third", "Mini 2 Third"]);
  await app.user.keyboard("{Enter}");
  expect(await sent(app)).toMatchObject({ model: "Third/Mini 1" });
});

test("one provider, or none named, has no headings and names no provider", async () => {
  const one = from("First", "Step 5", "Step 6");
  const { user } = claudeApp([{ ...one[0]!, isDefault: true }, one[1]!]);
  await openModels(user);
  expect(screen.queryByRole("group", { name: /models?$/ })).toBeNull();
  expect(rowNames()).toEqual(["Step 5 Default", "Step 6"]);
  expect(pickerButton().title).toBe("Step 5");
});

test("hiding the agent's default model also leaves out the row that would start it", async () => {
  const source = createMockSource({
    projects: [project("p1", "alpha")],
    sessions: [],
    settings: {
      ...sampleSettings,
      newSessionAgent: {
        agent: "sample-ready",
        model: "sample-small",
        thinkingLevel: null,
        fast: false,
      },
      agentPreferences: { "sample-ready": { hidden: ["sample-large"] } },
    },
  });
  const { user } = renderApp({ source });
  act(() => showView({ kind: "new" }));
  await user.click(await screen.findByRole("button", { name: /^Agent and model, .*Sample small/ }));
  const popup = within(await screen.findByRole("dialog", { name: "Agent and model" }));
  await popup.findByRole("button", { name: /^Sample small/ });
  expect(popup.queryByRole("button", { name: /^Agent's default/ })).toBeNull();
  expect(popup.queryByRole("button", { name: /^Sample large/ })).toBeNull();
});

describe("favorite models kept by the server", () => {
  beforeEach(() => localStorage.clear());

  const key = browserKey();
  const small = { agent: "fake", model: "small", name: "Small" };
  const large = { agent: "fake", model: "large", name: "Large", provider: "Harbor" };
  const added = result({});
  const refusal = (code: string) => ({ outcome: "error", code, message: "No." }) as const;
  const lost = (reason: "connection_lost" | "not_connected") =>
    ({ outcome: "failure", reason }) as const;
  const list = (seq: number, models: FavoriteModel[]): Entity => ({
    kind: "favorites",
    id: "machine",
    seq,
    data: { models },
  });
  const keep = (...models: FavoriteModel[]) => localStorage.setItem(key, JSON.stringify(models));

  async function connect({ features = ["favorites"], models = [] as FavoriteModel[] } = {}) {
    const fake = fakeServer(connectedState(1, "0.0.0", features));
    const source = createServerSource(fake.server);
    await flush();
    const subscribed = async (connection: number) => {
      fake.subscribed(connection, {
        epoch: `e${connection}`,
        seq: 2,
        reset: true,
        entities: [machine("forge", 1), ...(features.length ? [list(2, models)] : [])],
      });
      await flush();
    };
    await subscribed(1);
    const favorites = source.favorites!;
    return {
      fake,
      favorites,
      sent: () =>
        fake.requests.filter(({ method }) => method.startsWith("favorites.")).map((r) => r.params),
      reconnect: async () => {
        fake.setState({ ...connectedState(1), state: "connecting" } as never);
        fake.setState(connectedState(2, "0.0.0", features));
        await flush();
        await subscribed(2);
      },
    };
  }

  test("a server without the feature keeps the browser's list and is asked nothing", async () => {
    keep(small);
    const { favorites, sent } = await connect({ features: [] });
    expect(favorites.models()).toBeUndefined();
    expect(sent()).toEqual([]);
    expect(readBrowserFavorites(key)).toEqual([small]);
  });

  test("the browser's list moves one model at a time, in order, once", async () => {
    keep(small, large);
    const { fake, sent, reconnect } = await connect();
    expect(sent()).toEqual([small]);
    fake.replyTo("favorites.add", added);
    await flush();
    expect(sent()).toEqual([large]);
    fake.replyTo("favorites.add", added);
    await flush();
    expect(localStorage.getItem(key)).toBeNull();
    await reconnect();
    expect(sent()).toEqual([]);
  });

  test("a model whose answer was lost is not sent again, and the rest move later", async () => {
    keep(small, large);
    const { fake, sent, reconnect } = await connect();
    fake.replyTo("favorites.add", lost("connection_lost"));
    await reconnect();
    expect(sent()).toEqual([large]);
  });

  test("a model that was never sent, or met a passing error, stays for the next connection", async () => {
    for (const answer of [lost("not_connected"), refusal("internal")]) {
      keep(small, large);
      const { fake, sent, reconnect } = await connect();
      fake.replyTo("favorites.add", answer);
      await flush();
      expect(readBrowserFavorites(key)).toEqual([small, large]);
      await reconnect();
      expect(sent()).toEqual([small]);
    }
  });

  test("a model the server will never take is dropped", async () => {
    keep(small, large);
    const { fake, sent } = await connect();
    fake.replyTo("favorites.add", refusal("limit_reached"));
    await flush();
    expect(sent()).toEqual([large]);
    expect(readBrowserFavorites(key)).toEqual([]);
  });

  test("a star and its removal show at once, and go back with a reason when refused", async () => {
    const { fake, favorites } = await connect({ models: [large] });
    const star = favorites.toggle(small);
    expect(favorites.models()).toEqual([large, small]);
    fake.replyTo("favorites.add", refusal("limit_reached"));
    expect(await star).toBe(fullText);
    expect(favorites.models()).toEqual([large]);
    const unstar = favorites.toggle(large);
    expect(favorites.models()).toEqual([]);
    fake.replyTo("favorites.remove", lost("connection_lost"));
    expect(await unstar).toBe(unansweredText);
    expect(favorites.models()).toEqual([large]);
  });

  test("a star taken back before its answer stays back", async () => {
    const { fake, favorites, sent } = await connect();
    const star = favorites.toggle(small);
    const unstar = favorites.toggle(small);
    expect(sent()).toEqual([small, { agent: "fake", model: "small" }]);
    fake.changed(1, "e1", 2, 3, [list(3, [small])]);
    fake.replyTo("favorites.add", added);
    expect(await star).toBeUndefined();
    expect(favorites.models()).toEqual([]);
    fake.changed(1, "e1", 3, 4, [list(4, [])]);
    fake.replyTo("favorites.remove", added);
    expect(await unstar).toBeUndefined();
    expect(favorites.models()).toEqual([]);
  });

  test("another client's change shows, and the list stays while disconnected", async () => {
    const { fake, favorites } = await connect({ models: [small] });
    fake.changed(1, "e1", 2, 3, [list(3, [small, large])]);
    expect(favorites.models()).toEqual([small, large]);
    fake.setState({ ...connectedState(1), state: "connecting" } as never);
    expect(favorites.models()).toEqual([small, large]);
  });

  test("the picker shows the server's list and says when a star was refused", async () => {
    const { fake, favorites } = await connect({ models: [small] });
    const agent: Agent = {
      id: "fake",
      name: "Fake",
      state: "ready",
      version: null,
      message: null,
      modes: [],
      capabilities: { ...noCapabilities, models: true },
    };
    const row = { description: null, isDefault: false, levels: [] };
    const source = {
      ...createMockSource(
        { projects: [project("p1", "api")], sessions: [] },
        {
          agents: [agent],
          models: {
            fake: [
              { ...row, id: "small", name: "Small", isDefault: true },
              { ...row, id: "large", name: "Large" },
            ],
          },
        },
      ),
      favorites,
    };
    const { user } = renderApp({ source });
    const star = (name: string) => screen.getByRole("button", { name: `Favorite ${name}` });
    await user.click(await screen.findByRole("button", { name: /Agent and model, Fake Small/ }));
    expect(star("Small").getAttribute("aria-pressed")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Fake" }));
    await user.click(star("Large"));
    expect(star("Large").getAttribute("aria-pressed")).toBe("true");
    expect(localStorage.getItem(key)).toBeNull();
    await act(async () => {
      fake.replyTo("favorites.add", refusal("not_allowed"));
      await flush();
    });
    expect(star("Large").getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("alert").textContent).toBe(refusedText);
    act(() => fake.changed(1, "e1", 2, 3, [list(3, [])]));
    expect(star("Small").getAttribute("aria-pressed")).toBe("false");
  });
});

test.each([false, true])(
  "the three shortcuts open only their own choices, existing session %s",
  async (existing) => {
    const { user } = claudeApp(
      [opus, sonnet],
      existing ? { model: "opus", thinkingLevel: "low" } : undefined,
    );
    if (existing) act(() => showView({ kind: "session", id: "a" }));
    await screen.findByRole("button", { name: /Agent and model, Claude Code Opus/ });
    for (const [key, name] of [
      ["1", "Agent and model"],
      ["2", "Effort"],
      ["3", "Permissions"],
    ] as const) {
      screen.getByRole("textbox", { name: "Message" }).focus();
      await user.keyboard(`{Control>}{Alt>}${key}{/Alt}{/Control}`);
      const dialog = within(await screen.findByRole("dialog", { name }));
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
      expect(!!dialog.queryByRole("searchbox")).toBe(key === "1");
      expect(!!dialog.queryByRole("button", { name: "High" })).toBe(key === "2");
      expect(!!dialog.queryByText(/asks before edits/)).toBe(key === "3");
      await user.keyboard("{Escape}");
    }
  },
);

test("a new session carries supported effort and speed across models and drops unsupported choices", async () => {
  const { user } = claudeApp([
    { ...opus, fast: true },
    { ...sonnet, fast: true },
    { ...sonnet, id: "lite", name: "Lite", levels: [levels[0]!] },
  ]);
  await user.click(await screen.findByRole("button", { name: "Effort, Not set" }));
  await user.click(screen.getByRole("button", { name: "High" }));
  await user.click(screen.getByRole("button", { name: "Fast mode" }));
  await chooseModel(user, "Sonnet");
  expect(screen.getByRole("button", { name: "Effort, High, Fast mode" })).toBeTruthy();
  await chooseModel(user, "Lite");
  await user.click(screen.getByRole("button", { name: "Effort, Not set" }));
  expect(screen.getByRole("button", { name: "Low" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "High" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Fast mode" })).toBeNull();
});

test.each(["tab", "Favorites"])(
  "switching agents through %s remembers model and effort",
  async (via) => {
    const { user, button } = await openAgents();
    if (via === "Favorites") await user.click(button("Favorite Small"));
    await chooseModel(user, "Small");
    await user.click(await screen.findByRole("button", { name: "Effort, Not set" }));
    await user.click(screen.getByRole("button", { name: "High" }));
    await openPicker(user);
    await user.click(button("pi"));
    if (via === "Favorites") {
      await user.click(button("Favorite models"));
      await chooseModel(user, "Small");
    } else await user.click(button("codex"));
    expect(
      await screen.findByRole("button", { name: /Agent and model, codex Small/ }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Effort, High" })).toBeTruthy();
  },
);

test("reset a stored custom model after model selection disappears", async () => {
  const source = createMockSource(
    {
      projects: [project("p1")],
      sessions: [
        session("a", { state: "done", agent: "pebble", model: "old", thinkingLevel: "high" }),
      ],
    },
    {
      agents: [
        {
          ...claude,
          id: "pebble",
          name: "Pebble",
          capabilities: noCapabilities,
          acp: { auth: [] },
        },
      ],
    },
  );
  const change = vi.spyOn(source, "setModel");
  const { user } = renderApp({ source });
  act(() => showView({ kind: "session", id: "a" }));
  await user.click(await screen.findByRole("button", { name: /Agent and model/ }));
  await user.click(screen.getByRole("button", { name: "Agent's default" }));
  expect(change).toHaveBeenCalledWith("a", null, null);
});

describe("the name on the button", () => {
  const large = {
    id: "sample-large",
    name: "Sample Large",
    description: null,
    isDefault: true,
    levels: [],
  };
  const agent: Agent = {
    id: "pi",
    name: "Pi",
    state: "ready",
    version: null,
    message: null,
    modes: [],
    capabilities: { ...noCapabilities, models: true },
  };

  function Form({ model }: { model: string | null }) {
    const from = useStartingAgent();
    const value = { agent: "pi", model, thinkingLevel: null };
    return <AgentLine label="Model" from={from} value={value} onChange={change} />;
  }
  const change = vi.fn();
  beforeEach(() => change.mockClear());

  function open(model: string | null = large.id) {
    const source = createMockSource({ projects: [project("p1")], sessions: [] });
    const agents = deferred<Outcome<Agent[]>>();
    const models = deferred<Outcome<Model[]>>();
    const listAgents = vi.spyOn(source, "listAgents").mockReturnValue(agents.promise);
    vi.spyOn(source, "listModels").mockReturnValue(models.promise);
    const show = () =>
      render(
        <TooltipProvider>
          <SourceProvider source={source}>
            <Form model={model} />
          </SourceProvider>
        </TooltipProvider>,
      );
    const listed = () => act(async () => agents.resolve(ok([agent])));
    const read = (outcome: Outcome<Model[]>) => act(async () => models.resolve(outcome));
    return { source, listAgents, agents, listed, read, show, ...show() };
  }
  const text = () => screen.getByRole("button", { name: /^Agent and model/ }).textContent;

  test("says that models are read until the name is there, and saves nothing", async () => {
    const { listed, read } = open();
    expect(text()).toBe("Loading models");
    await listed();
    expect(text()).toBe("Loading models");
    await read(ok([large]));
    expect(text()).toBe("Sample Large");
    expect(change).not.toHaveBeenCalled();
  });

  test("shows the id of a model that the list does not have", async () => {
    const { listed, read } = open("older");
    await listed();
    await read(ok([large]));
    expect(text()).toBe("older");
  });

  test("shows the id when the models or the agents could not be read", async () => {
    const first = open();
    await first.listed();
    await first.read(failed("No answer."));
    expect(text()).toBe("sample-large");
    first.unmount();
    const { agents } = open();
    await act(async () => agents.resolve(failed("No answer.")));
    expect(text()).toBe("sample-large");
  });

  test("keeps the agent's default as it was", async () => {
    const { listed, read } = open(null);
    expect(text()).toBe("Loading agents");
    await listed();
    expect(text()).toBe("Pi");
    await read(ok([large]));
    expect(text()).toBe("Sample Large");
  });

  test("has a name that is known at once while a form reads the agents again", async () => {
    const { listed, read, unmount, show, listAgents } = open();
    await listed();
    await read(ok([large]));
    unmount();
    listAgents.mockReturnValue(new Promise(() => {}));
    show();
    expect(text()).toBe("Sample Large");
    expect(screen.getByRole("button", { name: "Agent and model, Pi Sample Large" })).toBeTruthy();
  });
});

function copilotApp(tiers: NonNullable<Model["contextTiers"]>) {
  const source = createMockSource(
    { projects: [project("p1", "alpha")], sessions: [] },
    {
      agents: [{ ...claude, id: "copilot", name: "Copilot" }],
      models: {
        copilot: [
          {
            ...opus,
            contextTiers: tiers,
            defaultContextTier: "small",
            retirementDate: new Date(Date.now() - 86400000).toISOString().slice(0, 10),
            retentionNote: "Kept for a week",
          },
        ],
      },
    },
  );
  source.listCopilotAgents = async () =>
    ok({
      agents: [
        { id: "a", name: "Editor", source: "user", description: "Checks grammar" },
        {
          id: "b",
          name: "Editor",
          source: "project",
          description: "Checks style",
          unavailableReason: "Invalid file name",
        },
      ],
    });
  return { start: vi.spyOn(source, "startSession"), ...renderApp({ source }) };
}
const smallTier = { id: "small", tokens: 200000, extraCost: false };
const bigTier = { id: "big", tokens: 1000000, extraCost: false };

test("Copilot shows one window only as model information and distinguishes agent sources", async () => {
  const { user } = copilotApp([smallTier]);
  await user.click(
    await screen.findByRole("button", { name: /Agent and model, GitHub Copilot Opus/ }),
  );
  expect(await screen.findByText(/Retirement was scheduled for .*Kept for a week/)).toBeTruthy();
  await user.keyboard("{Escape}");
  await user.click(effortButton()!);
  expect(screen.queryByText(/Context window/)).toBeNull();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Agent, Ordinary session" }));
  expect(await screen.findByText("Checks grammar")).toBeTruthy();
  expect(screen.getByText("Invalid file name").closest("button")?.disabled).toBe(true);
  await user.click(screen.getByText("Checks grammar"));
  expect(screen.getByRole("button", { name: "Agent, Editor · Personal" })).toBeTruthy();
});
test.each([false, true, null])(
  "Copilot context pricing %s keeps the default separate from a keyboard choice",
  async (extraCost) => {
    const { user } = copilotApp([smallTier, { ...bigTier, extraCost }]);
    await screen.findByRole("button", { name: /Agent and model, GitHub Copilot Opus/ });
    await user.click(effortButton()!);
    await user.click(await screen.findByRole("button", { name: /^Context window/ }));
    const preferred = extraCost === false ? "1M" : "200K";
    expect(
      screen.getByRole("button", { name: new RegExp(preferred + " tokens .*Default") }).ariaPressed,
    ).toBe("true");
    if (extraCost) expect(screen.getByText("Each token costs more")).toBeTruthy();
    const choice = screen.getByRole("button", {
      name: extraCost === false ? /200K tokens/ : /1M tokens/,
    });
    choice.focus();
    await user.keyboard("{Enter}");
    expect(effortButton()?.textContent).toContain(extraCost === false ? "200K" : "1M");
  },
);

test("Escape keeps the window, and choosing the priced window sends both Copilot choices", async () => {
  const { user, start } = copilotApp([
    smallTier,
    { ...bigTier, extraCost: true, priceNote: "2× per token" },
  ]);
  await screen.findByRole("button", { name: /Agent and model, GitHub Copilot Opus/ });
  await user.click(screen.getByRole("button", { name: "Agent, Ordinary session" }));
  await user.click(await screen.findByText("Checks grammar"));
  await user.click(effortButton()!);
  await user.click(await screen.findByRole("button", { name: /^Context window/ }));
  const big = await screen.findByRole("button", { name: /1M tokens.*2× per token/ });
  expect(big.ariaPressed).toBe("false");
  expect(screen.getByRole("button", { name: /200K tokens/ }).ariaPressed).toBe("false");
  big.focus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "Context window" })).toBeNull();
  expect(effortButton()?.textContent).not.toContain("200K");
  await user.click(await screen.findByRole("button", { name: /^Context window/ }));
  await user.click(await screen.findByRole("button", { name: /1M tokens.*2× per token/ }));
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Check this draft");
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(start.mock.lastCall?.[0]).toMatchObject({
    agent: "copilot",
    copilotAgent: "a",
    contextTier: "big",
    model: "opus",
  });
});

test("the larger equal-price window shown for the default model reaches the start request", async () => {
  const { user, start } = copilotApp([smallTier, bigTier]);
  await screen.findByRole("button", { name: /Agent and model, GitHub Copilot Opus/ });
  expect(effortButton()?.textContent).toContain("1M");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Hello");
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(start.mock.lastCall?.[0]).toMatchObject({ model: "opus", contextTier: "big" });
});

test("Ctrl and a visible row number select a model and leave added-agent choices open", async () => {
  const model = {
    id: "day",
    name: "Same beginning, different ending Day",
    description: null,
    isDefault: true,
    levels: [],
  };
  const source = createMockSource(
    { projects: [project("p1", "alpha")], sessions: [] },
    {
      agents: [
        {
          id: "acpink",
          modes: [],
          name: "Ink",
          state: "ready",
          version: null,
          message: null,
          capabilities: { ...noCapabilities, models: true },
          acp: { auth: [] },
        },
      ],
      models: {
        acpink: [
          model,
          {
            ...model,
            id: "night",
            name: "Same beginning, different ending Night",
            isDefault: false,
          },
        ],
      },
    },
  );
  vi.spyOn(source, "acpOffers").mockImplementation(async ({ model }) =>
    ok({
      known: true,
      commands: [],
      auth: [],
      options: [
        ...(model === "night"
          ? []
          : [
              {
                id: "ink",
                name: "Ink",
                currentValue: "blue",
                choices: [
                  { value: "blue", name: "Blue" },
                  { value: "green", name: "Green" },
                ],
              },
            ]),
        {
          id: "profile",
          name: "Profile",
          currentValue: "day",
          choices: [
            { value: "day", name: "Reader" },
            { value: "night", name: "Writer" },
          ],
        },
      ],
    }),
  );
  const start = vi.spyOn(source, "startSession");
  const { user } = renderApp({ source });
  await user.click(await screen.findByRole("button", { name: /Agent and model/ }));
  const writer = await screen.findByRole("button", { name: "Writer" });
  await user.click(writer);
  await user.click(screen.getByRole("button", { name: "Green" }));
  expect(writer.getAttribute("aria-pressed")).toBe("true");
  await user.keyboard("{Control>}2{/Control}");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /^Same .*Night/ }).getAttribute("aria-pressed")).toBe(
      "true",
    ),
  );
  expect(screen.getByRole("button", { name: "Writer" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("button", { name: "Green" })).toBeNull();
  await user.keyboard("{Escape}");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Hello");
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({ model: "night", acpOptions: [{ id: "profile", value: "night" }] }),
  );
});

test("when the last option disappears the session can forget unavailable choices", async () => {
  const source = createMockSource(
    {
      projects: [project("p1")],
      sessions: [
        session("a", { state: "done", agent: "acpink", model: null, thinkingLevel: null }),
      ],
    },
    {
      agents: [
        { ...claude, id: "acpink", name: "Ink", capabilities: noCapabilities, acp: { auth: [] } },
      ],
    },
  );
  vi.spyOn(source, "acpOffers").mockResolvedValue(
    ok({ options: [], commands: [], known: true, auth: [] }),
  );
  const change = vi.spyOn(source, "setModel").mockResolvedValue(ok(undefined));
  const { user } = renderApp({ source });
  act(() => showView({ kind: "session", id: "a" }));
  await user.click(await screen.findByRole("button", { name: /Agent and model/ }));
  await user.click(await screen.findByRole("button", { name: "Forget unavailable choices" }));
  expect(change).toHaveBeenCalledWith("a", null, null, undefined, undefined, undefined, []);
});
