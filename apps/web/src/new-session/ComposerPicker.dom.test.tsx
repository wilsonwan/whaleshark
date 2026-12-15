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
  await user.click(button("Large"));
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
    .getAllByRole("button", { name: /^(Agent's default|Default.*|Opus|Sonnet|default)$/ })
    .map((row) => row.textContent + (row.getAttribute("aria-pressed") === "true" ? " *" : ""));

test("the default model is selected while nothing is chosen, and nothing is sent", async () => {
  const { user, start } = claudeApp([opus, sonnet]);
  await user.click(
    await screen.findByRole("button", { name: /Agent and model, Claude Code Opus/ }),
  );
  expect(modelRows()).toEqual(["Opus *", "Sonnet"]);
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
  await user.click(screen.getByRole("button", { name: "Opus" }));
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
  expect(modelRows()).toEqual(["Opus *", "Sonnet"]);
  const effort = screen.getByRole("slider", { name: "Effort" });
  effort.focus();
  await user.keyboard("{ArrowLeft}");
  expect(setModel).toHaveBeenCalledWith("a", "opus", "low");
});
