import { act, screen, waitFor, within } from "@testing-library/react";
import { test, expect, vi } from "vite-plus/test";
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
  expect(toggle.querySelector(".ultracode-shimmer")).toBeNull();
  await user.click(toggle);
  expect(toggle.querySelector(".ultracode-shimmer")).toBeTruthy();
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

test("the default model is selected while nothing is chosen, and nothing is sent", async () => {
  const { user, start } = claudeApp([opus, sonnet]);
  await user.click(
    await screen.findByRole("button", { name: /Agent and model, Claude Code Opus/ }),
  );
  expect(modelRows()).toEqual(["Opus Default *", "Sonnet"]);
  await user.keyboard("{Escape}");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Hello");
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ model: null, thinkingLevel: null }));
});

test("choosing the default model by hand sends its id", async () => {
  const { user, start } = claudeApp([opus, sonnet]);
  await user.click(
    await screen.findByRole("button", { name: /Agent and model, Claude Code Opus/ }),
  );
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

test("a favorite of Claude Code's old default entry is left out", async () => {
  localStorage.setItem(
    "whaleshark.favoriteModels.local",
    JSON.stringify([
      { agent: "claudecode", model: "default", name: "Default (recommended)" },
      { agent: "claudecode", model: "sonnet", name: "Sonnet" },
    ]),
  );
  const { user } = claudeApp([opus, sonnet]);
  await user.click(await screen.findByRole("button", { name: /Agent and model/ }));
  await user.click(screen.getByRole("button", { name: "Favorite models" }));
  expect(modelRows()).toEqual(["Sonnet"]);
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

test("an unknown default level is not set, and nothing is sent", async () => {
  const app = claudeApp([opus, sonnet]);
  const effort = await openPicker(app.user);
  expect(effort.getAttribute("aria-valuetext")).toBe("Not set");
  expect(screen.getByText("Not set")).toBeTruthy();
  expect(pickerButton().textContent).toBe("Opus");
  expect(await sent(app)).toMatchObject({ thinkingLevel: null });
});

test("the first level can be picked while the level is not set", async () => {
  const app = claudeApp([opus, sonnet]);
  (await openPicker(app.user)).focus();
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

test("models of several providers are in sections, and only the selected model's is open", async () => {
  const app = claudeApp(many());
  await openModels(app.user);
  expect(expanded()).toEqual([
    ["First, 4 models", "false"],
    ["Second, 3 models", "true"],
    ["Third, 2 models", "false"],
  ]);
  expect(rowNames()).toEqual(["Step 5 Default", "Step 6", "Step 7"]);
  expect(screen.getByRole("group", { name: "Second, 3 models" })).toBeTruthy();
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

test("a short list has every section open", async () => {
  const app = claudeApp([opus, ...from("First", "Step 5"), ...from("Second", "Step 5")]);
  await openModels(app.user);
  expect(expanded()).toEqual([
    ["First, 1 model", "true"],
    ["Second, 1 model", "true"],
  ]);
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

test("favourites name the provider", async () => {
  const { user } = claudeApp(many());
  await openModels(user);
  await user.click(heading(/^First/));
  await user.click(screen.getByRole("button", { name: "Favorite Step 5, First" }));
  await user.click(screen.getByRole("button", { name: "Favorite Step 5, Second" }));
  await user.click(screen.getByRole("button", { name: "Favorite models" }));
  expect(rowNames()).toEqual(["Step 5 First", "Step 5 Second Default"]);
});

test("the button names the provider in its tooltip and accessible name only", async () => {
  const { user } = claudeApp(many());
  await openModels(user);
  expect(pickerButton().textContent).toBe("Step 5");
  expect(pickerButton().getAttribute("aria-label")).toContain("Step 5, Second");
  expect(pickerButton().title).toBe("Step 5 · Second");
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

test("the picker's name has single spaces and no space at the end", async () => {
  renderApp();
  act(() => showView({ kind: "new" }));
  const name = (await screen.findByRole("button", { name: /^Agent and model, / })).getAttribute(
    "aria-label",
  )!;
  expect(name).toBe(name.replace(/\s+/g, " ").trim());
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
