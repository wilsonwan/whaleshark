import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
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
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";
import { showView } from "../history/history";
import { createMockSource, sampleSettings } from "../sessions/mock";
import type { Session } from "../sessions/model";
import { noCapabilities, type Agent, type Model } from "../sessions/data";

test("searches, favorites and starts with the selected model, effort, speed and permissions", async () => {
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
        pi: [model],
      },
    },
  );
  const start = vi.spyOn(source, "startSession");
  const { user } = renderApp({ source });
  const button = (name: string) => screen.getByRole("button", { name });
  await user.click(await screen.findByRole("button", { name: /Agent and model, codex Large/ }));
  expect(screen.getAllByRole("button", { name: /^(antigravity|codex|pi)$/ })).toEqual([
    button("antigravity"),
    button("codex"),
    button("pi"),
  ]);
  await user.click(button("Small"));
  expect(screen.queryByRole("button", { name: "Fast mode" })).toBeNull();
  await user.click(button("Large Default"));
  expect(button("Fast mode")).toBeTruthy();
  await user.type(screen.getByRole("searchbox"), "large");
  expect(screen.queryByRole("button", { name: "Small" })).toBeNull();
  await user.click(button("Favorite Large"));
  await user.click(button("pi"));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Fast mode" })).toBeNull());
  await user.click(button("Favorite models"));
  await user.click(button("Large"));
  const effort = await screen.findByRole("slider", { name: "Effort" });
  effort.focus();
  await user.keyboard("{ArrowRight}");
  expect(effort.getAttribute("aria-valuetext")).toBe("High");
  await user.click(button("Fast mode"));
  await user.click(button("Permission mode"));
  await user.click(await screen.findByRole("button", { name: /Ask for everything/ }));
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
  const toggle = await screen.findByRole("button", { name: "Ultracode" });
  await user.click(toggle);
  await user.click(await screen.findByRole("button", { name: "Fast mode" }));
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  await user.keyboard("{Escape}");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Hello");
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

const modelRows = () =>
  within(screen.getByRole("dialog", { name: "Agent and model" }))
    .getAllByRole("button", { name: /^(Agent's default|Opus|Sonnet|default)( Default)?$/ })
    .map(
      (row) => row.textContent.trim() + (row.getAttribute("aria-pressed") === "true" ? " *" : ""),
    );

test("the default model is selected while nothing is chosen, and choosing it by hand sends its id", async () => {
  const { user, start } = claudeApp([opus, sonnet]);
  await user.click(
    await screen.findByRole("button", { name: /Agent and model, Claude Code Opus/ }),
  );
  expect(modelRows()).toEqual(["Opus Default *", "Sonnet"]);
  await user.click(screen.getByRole("button", { name: "Opus Default" }));
  await user.keyboard("{Escape}");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Hello");
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ model: "opus" }));
});

test("an agent that reports no default has one row for it, selected", async () => {
  const { user } = claudeApp([{ ...opus, isDefault: false }, sonnet]);
  await user.click(await screen.findByRole("button", { name: /Agent and model/ }));
  await screen.findByRole("button", { name: "Opus" });
  expect(modelRows()).toEqual(["Agent's default *", "Opus", "Sonnet"]);
  expect(screen.queryByRole("button", { name: "Favorite Agent's default" })).toBeNull();
});

test("a session stored with the old default entry shows the default model and its own level", async () => {
  const { user, setModel } = claudeApp([opus, sonnet], { model: "default", thinkingLevel: "high" });
  act(() => showView({ kind: "session", id: "a" }));
  await user.click(
    await screen.findByRole("button", { name: /Agent and model, Claude Code Opus High/ }),
  );
  expect(modelRows()).toEqual(["Opus Default *", "Sonnet"]);
  const effort = screen.getByRole("slider", { name: "Effort" });
  effort.focus();
  await user.keyboard("{ArrowLeft}");
  expect(setModel).toHaveBeenCalledWith("a", "opus", "low");
});

const effortSlider = () => screen.getByRole("slider", { name: "Effort" });
const pickerButton = () => screen.getByRole("button", { name: /^Agent and model, / });

async function openPicker(user: ReturnType<typeof claudeApp>["user"]) {
  await user.click(
    await screen.findByRole("button", { name: /Agent and model, Claude Code Opus/ }),
  );
  return screen.findByRole("slider", { name: "Effort" });
}

async function sent({ user, start }: ReturnType<typeof claudeApp>) {
  await user.keyboard("{Escape}");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Hello");
  await user.click(screen.getByRole("button", { name: "Send" }));
  return start.mock.lastCall![0];
}

test("the slider rests on the default level, marked, and nothing is sent", async () => {
  const app = claudeApp([{ ...opus, defaultLevel: "high" }, sonnet]);
  const effort = await openPicker(app.user);
  expect(effort.getAttribute("aria-valuetext")).toBe("High, default");
  expect(pickerButton().textContent).toBe("OpusHigh");
  expect(await sent(app)).toMatchObject({ model: null, thinkingLevel: null });
});

test("a level picked by hand is sent, the marked one too", async () => {
  const app = claudeApp([{ ...opus, defaultLevel: "high" }, sonnet]);
  (await openPicker(app.user)).focus();
  await app.user.keyboard("{ArrowLeft}");
  expect(effortSlider().getAttribute("aria-valuetext")).toBe("Low");
  expect(pickerButton().textContent).toBe("OpusLow");
  await app.user.keyboard("{ArrowRight}");
  expect(effortSlider().getAttribute("aria-valuetext")).toBe("High, default");
  expect(await sent(app)).toMatchObject({ thinkingLevel: "high" });
});

test("an unknown default level is not set, and the first level can then be picked", async () => {
  const app = claudeApp([opus, sonnet]);
  const effort = await openPicker(app.user);
  expect(effort.getAttribute("aria-valuetext")).toBe("Not set");
  expect(screen.getByText("Not set")).toBeTruthy();
  expect(pickerButton().textContent).toBe("Opus");
  effort.focus();
  await app.user.keyboard("{ArrowRight}");
  expect(effortSlider().getAttribute("aria-valuetext")).toBe("Low");
  expect(screen.queryByText("Not set")).toBeNull();
  expect(await sent(app)).toMatchObject({ thinkingLevel: "low" });
});

const from = (provider: string, ...names: string[]): Model[] =>
  names.map((name) => ({ ...sonnet, id: `${provider}/${name}`, name, provider }));
const heading = (name: RegExp) => screen.getByRole("button", { name });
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

test("models of several providers are in sections, only the selected model's is open, and the button names its provider in its tooltip and name", async () => {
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
});

test("a section opens and closes, and choosing a model in it closes no other", async () => {
  const app = claudeApp(many());
  await openModels(app.user);
  await app.user.click(heading(/^Third/));
  await app.user.click(screen.getByRole("button", { name: "Mini 2" }));
  expect(expanded().map(([, open]) => open)).toEqual(["false", "true", "true"]);
  await app.user.click(heading(/^Second/));
  expect(rowNames()).toEqual(["Mini 1", "Mini 2"]);
  expect(await sent(app)).toMatchObject({ model: "Third/Mini 2" });
});

test("keys move over headings and open rows, and Enter opens a section and picks a model", async () => {
  const app = claudeApp(many());
  await openModels(app.user);
  const { user } = app;
  const focused = () =>
    document.activeElement!.getAttribute("aria-label") ?? document.activeElement!.textContent;
  await user.click(screen.getByRole("searchbox"));
  await user.keyboard("{ArrowDown}");
  expect(focused()).toBe("First, 4 models");
  await user.keyboard("{ArrowDown}{ArrowDown}");
  expect(focused()).toContain("Step 5");
  await user.keyboard("{End}");
  expect(focused()).toBe("Third, 2 models");
  await user.keyboard("{Enter}{End}");
  expect(focused()).toContain("Mini 2");
  await user.keyboard("{Enter}{Home}");
  expect(focused()).toBe("First, 4 models");
  await user.keyboard("{ArrowUp}");
  expect(focused()).toBe("Search models");
  expect(await sent(app)).toMatchObject({ model: "Third/Mini 2" });
});

test("a search is one flat list that names and finds the provider, and Enter picks the first", async () => {
  const app = claudeApp(many());
  await openModels(app.user);
  await app.user.type(screen.getByRole("searchbox"), "step 5");
  expect(screen.queryByRole("group", { name: /models?$/ })).toBeNull();
  expect(rowNames()).toEqual(["Step 5 First", "Step 5 Second Default"]);
  await app.user.clear(screen.getByRole("searchbox"));
  await app.user.type(screen.getByRole("searchbox"), "third");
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
  expect(pickerButton().title).toBe("");
});

test("the picker opens with the model search focused, so typing finds a model", async () => {
  const { user } = renderApp();
  act(() => showView({ kind: "new" }));
  await user.click(await screen.findByRole("button", { name: /^Agent and model, / }));
  const popup = await screen.findByRole("dialog", { name: "Agent and model" });
  await waitFor(() =>
    expect(document.activeElement).toBe(
      within(popup).getByRole("searchbox", { name: "Search models" }),
    ),
  );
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
