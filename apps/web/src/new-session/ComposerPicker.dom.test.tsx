import { act, screen, waitFor, within } from "@testing-library/react";
import { test, expect, vi } from "vite-plus/test";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";
import { showView } from "../history/history";
import { createMockSource } from "../sessions/mock";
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

test("models of the same name show their provider, and the search finds it", async () => {
  const from = (id: string, provider: string): Model => ({
    ...sonnet,
    id,
    name: "Step 5",
    description: `Provider: ${provider}`,
  });
  const { user } = claudeApp([opus, from("one/step", "First"), from("two/step", "Second")]);
  await openPicker(user);
  expect(
    screen.getAllByRole("button", { name: /^Step 5/ }).map((row) => row.textContent.trim()),
  ).toEqual(["Step 5 First", "Step 5 Second"]);
  await user.type(screen.getByRole("searchbox"), "second");
  expect(screen.getByRole("button", { name: "Step 5 Second" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Step 5 First" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Favorite Step 5, Second" }));
  await user.click(screen.getByRole("button", { name: "Favorite models" }));
  expect(screen.getByRole("button", { name: "Step 5 Second" })).toBeTruthy();
});
