import type { NewSessionAgent } from "@whaleshark/protocol";
import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { showView } from "../history/history";
import { noCapabilities, type Agent, type Model } from "../sessions/data";
import { createMockSource, sampleSettings } from "../sessions/mock";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { project } from "../test/sessions";

const agent = (id: string, name: string, change: Partial<Agent> = {}): Agent => ({
  id,
  name,
  state: "ready",
  version: null,
  message: null,
  modes: [{ mode: "ask", enforcedBy: "agent" }],
  capabilities: { ...noCapabilities, models: true },
  ...change,
});
const levels = [
  { id: "low", name: "Low" },
  { id: "high", name: "High" },
];
const model = (id: string, name: string, isDefault = false): Model => ({
  id,
  name,
  description: null,
  isDefault,
  fast: true,
  levels,
  defaultLevel: "low",
});
const models = {
  claudecode: [model("opus", "Opus", true), model("sonnet", "Sonnet")],
  codex: [model("large", "Large", true), model("small", "Small")],
};
const small: NewSessionAgent = {
  agent: "codex",
  model: "small",
  thinkingLevel: "high",
  fast: true,
};

function app(
  set: NewSessionAgent | null | undefined,
  agents = [agent("claudecode", "Claude Code"), agent("codex", "Codex")],
  agentPreferences = sampleSettings.agentPreferences,
) {
  const settings = { ...sampleSettings, newSessionAgent: set, agentPreferences };
  const source = createMockSource(
    { projects: [project("p1", "alpha")], sessions: [], settings },
    { agents, models },
  );
  return {
    start: vi.spyOn(source, "startSession"),
    update: vi.spyOn(source, "updateSettings"),
    ...renderApp({ source }),
  };
}
type User = ReturnType<typeof app>["user"];

const picker = (name: RegExp) => screen.findByRole("button", { name });
const popup = () => within(screen.getByRole("dialog", { name: "Agent and model" }));

async function settingsPage() {
  act(() => openSettings("agents"));
  return within(await screen.findByRole("dialog", { name: "Agents" }));
}

async function send(user: User, text: string) {
  await user.type(screen.getByRole("textbox", { name: "Message" }), text);
  await user.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(document.querySelector('[data-view="session"]')).toBeTruthy());
  act(() => showView({ kind: "new" }));
}

test("not set, the row shows what a session would start with, and picking that sets it", async () => {
  const { user, update } = app(null);
  const page = await settingsPage();
  const trigger = await page.findByRole("button", {
    name: /Agent and model, Claude Code Opus Low/,
  });
  expect(page.getByText(/Chosen automatically\./)).toBeTruthy();
  expect(page.queryByRole("button", { name: "Use automatic" })).toBeNull();
  await user.click(trigger);
  expect(popup().queryByRole("button", { name: "Ultracode" })).toBeNull();
  expect(popup().queryByRole("button", { name: "Permission mode" })).toBeNull();
  await user.click(popup().getByRole("button", { name: "Opus Default" }));
  expect(update).toHaveBeenLastCalledWith({
    newSessionAgent: { agent: "claudecode", model: "opus", thinkingLevel: null, fast: false },
  });
  await user.click(popup().getByRole("button", { name: "Fast mode" }));
  expect(update).toHaveBeenLastCalledWith({
    newSessionAgent: { agent: "claudecode", model: "opus", thinkingLevel: null, fast: true },
  });
});

test("set, the row shows it, and Use automatic clears it", async () => {
  const { user, update } = app(small);
  const page = await settingsPage();
  await page.findByRole("button", { name: /Agent and model, Codex Small High/ });
  expect(page.queryByText(/Chosen automatically/)).toBeNull();
  await user.click(page.getByRole("button", { name: "Use automatic" }));
  expect(update).toHaveBeenCalledExactlyOnceWith({ newSessionAgent: null });
  await page.findByRole("button", { name: /Agent and model, Claude Code Opus/ });
});

test("a server without the setting asks for an update", async () => {
  app(undefined);
  const page = await settingsPage();
  expect(page.getByText(/^Update the server on/)).toBeTruthy();
  expect(page.queryByRole("button", { name: /^Agent and model/ })).toBeNull();
});

const passedOver = /Agent and model, Claude Code Opus/;

test.each([
  [
    "an agent that is not listed",
    { ...small, agent: "gone" },
    /^gone is not available on/,
    passedOver,
  ],
  [
    "an agent that cannot run",
    small,
    /^Codex cannot run on .*: Sign in first\./,
    /Agent and model, Codex Small High/,
  ],
  [
    "a model that is not listed",
    { ...small, model: "old" },
    /^Codex on .* lists the model old\./,
    passedOver,
  ],
])(
  "%s is named and kept, and New session starts with what it can",
  async (title, set, line, used) => {
    const signedOut = agent("codex", "Codex", { state: "signed-out", message: "Sign in first." });
    const codex = title.endsWith("cannot run") ? signedOut : agent("codex", "Codex");
    const { source, update } = app(set, [agent("claudecode", "Claude Code"), codex]);
    expect(await picker(used)).toBeTruthy();
    const page = await settingsPage();
    expect(await page.findByText(line)).toBeTruthy();
    expect(update).not.toHaveBeenCalled();
    expect(source.getState()?.settings?.newSessionAgent).toEqual(set);
  },
);

test("a session starts with what is set, a pick is for one session, and the next goes back", async () => {
  const { user, start } = app(small);
  await user.click(await picker(/Agent and model, Codex Small High/));
  expect(popup().getByRole("button", { name: "Small" }).getAttribute("aria-pressed")).toBe("true");
  expect(popup().getByRole("button", { name: "Large Default" })).toBeTruthy();
  await user.keyboard("{Escape}");
  await send(user, "First");
  expect(start).toHaveBeenLastCalledWith(
    expect.objectContaining({ agent: "codex", model: "small", thinkingLevel: "high", fast: true }),
  );
  await user.click(await picker(/Agent and model, Codex Small High/));
  await user.click(popup().getByRole("button", { name: "Claude Code" }));
  await user.click(await popup().findByRole("button", { name: "Sonnet" }));
  await user.keyboard("{Escape}");
  await picker(/Agent and model, Claude Code Sonnet/);
  await send(user, "Second");
  expect(start).toHaveBeenLastCalledWith(
    expect.objectContaining({ agent: "claudecode", model: "sonnet" }),
  );
  expect(await picker(/Agent and model, Codex Small High/)).toBeTruthy();
});

test("with nothing set, the last pick carries over to the next session", async () => {
  const { user } = app(null);
  await user.click(await picker(/Agent and model, Claude Code Opus/));
  await user.click(popup().getByRole("button", { name: "Sonnet" }));
  await user.keyboard("{Escape}");
  await send(user, "First");
  expect(await picker(/Agent and model, Claude Code Sonnet/)).toBeTruthy();
});

test("a new schedule starts from what is set, and a pick replaces it", async () => {
  const { user, source } = app(small);
  const write = vi.spyOn(source.schedules!, "write");
  act(() => showView({ kind: "schedules", machine: "local" }));
  await user.click(await screen.findByRole("button", { name: "New automation" }));
  const set = await screen.findByRole(
    "button",
    { name: /^Agent and model, Codex Small High/ },
    { timeout: 3000 },
  );
  expect(within(set).getByLabelText("Fast mode")).toBeTruthy();
  await user.type(screen.getByLabelText("Name"), "Nightly");
  await user.type(screen.getByLabelText(/Prompt/), "Report");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(write.mock.lastCall?.[2]).toMatchObject({
    target: { agent: "codex", model: "small", thinkingLevel: "high", fast: true },
  });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "New automation" })).toBeNull());
  await user.click(screen.getByRole("button", { name: "New automation" }));
  await user.click(await screen.findByRole("menuitem", { name: "Blank automation" }));
  await user.click(await picker(/^Agent and model, Codex Small High/));
  await user.click(await popup().findByRole("button", { name: /^Large/ }));
  await user.keyboard("{Escape}");
  expect(await picker(/^Agent and model, Codex Large Low/)).toBeTruthy();
});

test("the automation editor leaves out an agent turned off on its connection", async () => {
  const { user } = app(null, undefined, { codex: { off: true } });
  act(() => showView({ kind: "schedules", machine: "local" }));
  await user.click(await screen.findByRole("button", { name: "New automation" }));
  await user.click(await picker(/^Agent and model, Claude Code/));
  expect(popup().getByRole("button", { name: "Claude Code" })).toBeTruthy();
  expect(popup().queryByRole("button", { name: "Codex" })).toBeNull();
});
