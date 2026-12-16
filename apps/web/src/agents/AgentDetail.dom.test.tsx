import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { noCapabilities, type Agent, type Model } from "../sessions/data";
import { createMockSource, sampleSettings } from "../sessions/mock";
import { closeSettings, openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { project } from "../test/sessions";
import { failed, ok } from "../sessions/project-actions";

const agent = (id: string, name: string): Agent => ({
  id,
  name,
  state: "ready",
  version: null,
  message: null,
  modes: [{ mode: "ask", enforcedBy: "agent" }],
  capabilities: { ...noCapabilities, models: true },
});
const model = (id: string, name: string, isDefault = false): Model => ({
  id,
  name,
  description: null,
  isDefault,
  levels: [],
});

function app(newSessionAgent: typeof sampleSettings.newSessionAgent = null) {
  const source = createMockSource(
    {
      projects: [project("p1", "alpha")],
      sessions: [],
      settings: { ...sampleSettings, newSessionAgent },
    },
    {
      agents: [agent("claudecode", "Claude Code"), agent("codex", "Codex")],
      models: {
        claudecode: [model("opus", "Opus", true), model("sonnet", "Sonnet")],
        codex: [model("large", "Large", true), model("small", "Small")],
      },
    },
  );
  return {
    start: vi.spyOn(source, "startSession"),
    update: vi.spyOn(source, "updateSettings"),
    ...renderApp({ source }),
  };
}

async function codexDetail(user: ReturnType<typeof app>["user"]) {
  act(() => openSettings("agents"));
  const page = within(await screen.findByRole("dialog", { name: "Agents" }));
  await user.click(await page.findByRole("button", { name: "Codex settings and models" }));
  await page.findByRole("switch", { name: "Show Small in the picker" });
  return page;
}

const popup = () => within(screen.getByRole("dialog", { name: "Agent and model" }));

async function openPicker(user: ReturnType<typeof app>["user"]) {
  act(() => closeSettings());
  await user.click(await screen.findByRole("button", { name: /^Agent and model, / }));
  return popup();
}

test("a hidden model leaves the picker and comes back in its saved place", async () => {
  const { user, update, source } = app();
  const page = await codexDetail(user);
  expect(page.getByText("2 models, 2 shown, 0 favorites")).toBeTruthy();
  await user.click(page.getByRole("switch", { name: "Show Small in the picker" }));
  expect(update).toHaveBeenLastCalledWith({ agentPreferences: { codex: { hidden: ["small"] } } });
  await page.findByText("2 models, 1 shown, 0 favorites");
  await user.click(page.getByRole("button", { name: "Actions for Small" }));
  await user.click(await screen.findByRole("menuitem", { name: "Move up" }));
  await waitFor(() =>
    expect(source.getState()?.settings?.agentPreferences).toEqual({
      codex: { hidden: ["small"], order: ["small", "large"] },
    }),
  );
  let picker = await openPicker(user);
  await user.click(picker.getByRole("button", { name: "Codex" }));
  expect(picker.queryByRole("button", { name: /^Small/ })).toBeNull();
  expect(picker.getByRole("button", { name: /^Large/ })).toBeTruthy();
  const shownAgain = await codexDetail(user);
  await user.click(shownAgain.getByRole("button", { name: "Show all" }));
  picker = await openPicker(user);
  await user.click(picker.getByRole("button", { name: "Codex" }));
  const rows = picker
    .getAllByRole("button", { name: /^(Small|Large)/ })
    .map((row) => row.textContent);
  expect(rows).toEqual([expect.stringMatching(/^Small/), expect.stringMatching(/^Large/)]);
});

test("an added model shows as added, refuses a duplicate, and starts a session", async () => {
  const { user, update, start } = app();
  const page = await codexDetail(user);
  await user.type(page.getByRole("textbox", { name: "Model id for Codex" }), "small");
  await user.click(page.getByRole("button", { name: "Add" }));
  expect(page.getByRole("alert").textContent).toBe("The agent already lists this model.");
  await user.clear(page.getByRole("textbox", { name: "Model id for Codex" }));
  await user.type(page.getByRole("textbox", { name: "Model id for Codex" }), "fresh-1");
  await user.type(page.getByRole("textbox", { name: "Display name, optional" }), "Fresh");
  await user.click(page.getByRole("button", { name: "Add" }));
  expect(update).toHaveBeenLastCalledWith({
    agentPreferences: { codex: { added: [{ id: "fresh-1", name: "Fresh" }] } },
  });
  await page.findByRole("switch", { name: "Show Fresh in the picker" });
  expect(page.getByText("Added")).toBeTruthy();
  const picker = await openPicker(user);
  await user.click(picker.getByRole("button", { name: "Codex" }));
  await user.click(picker.getByRole("button", { name: /^Fresh/ }));
  await user.type(screen.getByRole("textbox", { name: "Message" }), "hello");
  await user.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(start).toHaveBeenCalled());
  expect(start.mock.calls[0]![0]).toMatchObject({ agent: "codex", model: "fresh-1" });
  expect(await start.mock.results[0]!.value).toMatchObject({ outcome: "started" });
});

test("a turned-off agent leaves the picker until turned on, and the default cannot be turned off", async () => {
  const { user } = app({ agent: "claudecode", model: null, thinkingLevel: null, fast: false });
  const page = await codexDetail(user);
  await user.click(page.getByRole("switch", { name: "Turned on" }));
  await page.findByText("Turned off");
  let picker = await openPicker(user);
  expect(picker.queryByRole("button", { name: "Codex" })).toBeNull();
  expect(picker.getByRole("button", { name: "Claude Code" })).toBeTruthy();
  const again = await codexDetail(user);
  await user.click(again.getByRole("switch", { name: "Turned on" }));
  picker = await openPicker(user);
  expect(picker.getByRole("button", { name: "Codex" })).toBeTruthy();
  act(() => openSettings("agents"));
  const agents = within(await screen.findByRole("dialog", { name: "Agents" }));
  await user.click(agents.getByRole("button", { name: "Claude Code settings and models" }));
  const claude = within(agents.getByRole("group", { name: "Claude Code" }));
  expect(claude.getByRole("switch", { name: "Turned on" }).hasAttribute("data-disabled")).toBe(
    true,
  );
  expect(claude.getByText(/is the default for new sessions/)).toBeTruthy();
});

test("the agent's own default model is marked as the agent's, apart from the default for new sessions", async () => {
  const { user } = app({ agent: "claudecode", model: "sonnet", thinkingLevel: null, fast: false });
  const page = await codexDetail(user);
  const row = page.getByText("Large").closest("li")!;
  expect(within(row as HTMLElement).getByText("Agent's default")).toBeTruthy();
  expect(page.queryByText("Default", { exact: true })).toBeNull();
});

test("Advanced is closed at first and keeps plain variables in full and secret ones by name only", async () => {
  const { user, update, source } = app();
  const setSecret = vi.spyOn(source, "setAgentSecret");
  const page = await codexDetail(user);
  const advanced = page.getByText("Advanced").closest("details")!;
  expect(advanced.open).toBe(false);
  await user.click(page.getByText("Advanced"));
  const variables = within(page.getByRole("region", { name: "Environment variables" }));

  await user.click(variables.getByRole("button", { name: "Add variable" }));
  let form = within(variables.getByRole("form", { name: "New variable" }));
  await user.type(form.getByRole("textbox", { name: "Name" }), "REGION");
  await user.type(form.getByRole("textbox", { name: "Value" }), "eu west");
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(update).toHaveBeenLastCalledWith({
    agentPreferences: { codex: { env: [{ name: "REGION", value: "eu west" }] } },
  });
  await variables.findByText("eu west");

  await user.click(variables.getByRole("button", { name: "Add variable" }));
  form = within(variables.getByRole("form", { name: "New variable" }));
  await user.type(form.getByRole("textbox", { name: "Name" }), "SERVICE_TOKEN");
  await user.click(form.getByRole("switch", { name: "Secret" }));
  await user.type(form.getByLabelText("Secret value"), "abc");
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(form.getByRole("alert").textContent).toBe(
    "A secret value needs at least four characters.",
  );
  expect(setSecret).not.toHaveBeenCalled();
  await user.type(form.getByLabelText("Secret value"), "-token");
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(setSecret).toHaveBeenLastCalledWith("codex", "SERVICE_TOKEN", "abc-token");
  await variables.findByText("Saved");
  expect(page.queryByText(/abc-token/)).toBeNull();
  expect(variables.getByRole("button", { name: "Replace SERVICE_TOKEN" })).toBeTruthy();

  await user.click(variables.getByRole("switch", { name: "SERVICE_TOKEN is secret" }));
  expect(setSecret).toHaveBeenLastCalledWith("codex", "SERVICE_TOKEN", null);
  form = within(await variables.findByRole("form", { name: "New variable" }));
  expect(form.getByRole<HTMLInputElement>("textbox", { name: "Name" }).value).toBe("SERVICE_TOKEN");
  expect(form.getByRole<HTMLInputElement>("textbox", { name: "Value" }).value).toBe("");
  expect(variables.queryByText("Saved")).toBeNull();

  await user.click(form.getByRole("button", { name: "Cancel" }));
  await user.click(variables.getByRole("button", { name: "Remove REGION" }));
  await waitFor(() =>
    expect(source.getState()?.settings?.agentPreferences?.codex?.env).toBeUndefined(),
  );
});

test("a variable the server refuses keeps the form and says why beside it", async () => {
  const { user, update } = app();
  update.mockResolvedValue(failed("The server refused the variable."));
  const page = await codexDetail(user);
  await user.click(page.getByText("Advanced"));
  const variables = within(page.getByRole("region", { name: "Environment variables" }));
  await user.click(variables.getByRole("button", { name: "Add variable" }));
  const form = within(variables.getByRole("form", { name: "New variable" }));
  await user.type(form.getByRole("textbox", { name: "Name" }), "REGION");
  await user.type(form.getByRole("textbox", { name: "Value" }), "eu");
  await user.click(form.getByRole("button", { name: "Save" }));
  expect((await variables.findByRole("alert")).textContent).toBe(
    "The server refused the variable.",
  );
  expect(variables.getByRole("form", { name: "New variable" })).toBeTruthy();
});

test("saving a variable checks the agent again, so the picker shows it ready with its models", async () => {
  const { user, source } = app();
  const claude = agent("claudecode", "Claude Code");
  const signedOut: Agent = {
    ...agent("codex", "Codex"),
    state: "signed-out",
    message: "Set CODEX_TOKEN to sign in.",
  };
  const list = vi.spyOn(source, "listAgents").mockResolvedValue(ok([claude, signedOut]));
  const models = vi.spyOn(source, "listModels");
  act(() => openSettings("agents"));
  const page = within(await screen.findByRole("dialog", { name: "Agents" }));
  await user.click(await page.findByRole("button", { name: "Codex settings and models" }));
  await user.click(page.getByText("Advanced"));
  const variables = within(page.getByRole("region", { name: "Environment variables" }));
  await user.click(variables.getByRole("button", { name: "Add variable" }));
  const form = within(variables.getByRole("form", { name: "New variable" }));
  await user.type(form.getByRole("textbox", { name: "Name" }), "CODEX_TOKEN");
  await user.type(form.getByRole("textbox", { name: "Value" }), "good");
  list.mockClear();
  list.mockResolvedValue(ok([claude, agent("codex", "Codex")]));
  await user.click(form.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(list).toHaveBeenCalledWith(true));
  expect(variables.getByText("good")).toBeTruthy();
  expect(models).toHaveBeenCalledWith("codex");

  const picker = await openPicker(user);
  await user.click(picker.getByRole("button", { name: "Codex" }));
  expect(picker.queryByRole("note", { name: "Codex problem" })).toBeNull();
  expect(await picker.findByText("Large")).toBeTruthy();
});
