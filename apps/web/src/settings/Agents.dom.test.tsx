import { readSavedSetting } from "../saved-settings";
import type { NewSessionAgent, TitleWriter } from "@whaleshark/protocol";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import { showView } from "../history/history";
import {
  noCapabilities,
  SourceProvider,
  type Agent,
  type Model,
  type SourceState,
  failed,
  type Outcome,
} from "../sessions";
import { createMockSource, sampleSettings, type MockSource } from "../sessions/mock";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { connectedState, liveSource, onLocal, result } from "../test/server";
import { project, session } from "../test/sessions";
import { deferred } from "../test/agents";
import { TitleWriterSetting } from "./TitleWriter";

describe("Agents and agent tools", () => {
  describe("Agent tools", () => {
    const settings = {
      kind: "settings",
      id: "machine",
      seq: 1,
      data: { ...sampleSettings, defaultPermissionMode: "auto" },
    } as const;
    const access = () => screen.getByRole("switch", { name: /Suggest changes/ });
    const answer = () => screen.getByRole("switch", { name: /Answer questions/ });
    const updates = (fake: Awaited<ReturnType<typeof liveSource>>["fake"]) =>
      fake.requests.filter((r) => r.method === "settings.update").map((r) => r.params);

    async function open() {
      act(() => {
        runCommand(commandById("settings.agent-tools"));
      });
      await screen.findByRole("group", { name: "Agent tools" });
      return screen.getAllByRole<HTMLInputElement>("textbox");
    }

    test("limits reject invalid pasted values and send just one change for Enter and blur", async () => {
      const { source } = renderApp();
      const save = vi.spyOn(source, "updateSettings");
      const inputs = await open();
      expect(inputs.map((i) => i.value)).toEqual(["4", "4", "3"]);
      for (const value of ["", "0", "1.5", "-1", "12x", "9"]) {
        fireEvent.change(inputs[0]!, { target: { value } });
        fireEvent.blur(inputs[0]!);
        expect(screen.getByRole("alert").textContent).toContain("1 to 8");
      }
      expect(save).not.toHaveBeenCalled();
      const running = inputs[1]!;
      fireEvent.change(running, { target: { value: "17" } });
      fireEvent.blur(running);
      expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toContainEqual(
        expect.stringContaining("1 to 16"),
      );
      fireEvent.change(running, { target: { value: "16" } });
      await act(async () => {
        fireEvent.keyDown(running, { key: "Enter" });
        fireEvent.blur(running);
      });
      expect(save).toHaveBeenCalledExactlyOnceWith({ subagentsRunning: 16 });
    });

    test("access follows the machine, sends one field, survives leaving the page and waits for reported values", async () => {
      const { source, fake } = await liveSource({ entities: [settings] });
      renderApp({ source });
      await open();
      expect(screen.getByText("You approve each one, even with full access")).toBeTruthy();
      expect(screen.getByText("Never approvals or secrets")).toBeTruthy();
      expect(document.body.textContent).not.toContain("personOnly");
      expect(fake.waiting()).not.toContain("settings.update");
      expect(access().getAttribute("aria-checked")).toBe("false");
      fireEvent.click(access());
      fireEvent.click(screen.getByRole("button", { name: "General" }));
      expect(screen.queryByRole("switch", { name: /Suggest changes/ })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Agent tools" }));
      fireEvent.click(access());
      expect(access().getAttribute("aria-disabled")).toBe("true");
      expect(access().getAttribute("aria-checked")).toBe("false");
      expect(updates(fake)).toEqual([{ agentSettingsAccess: "widened" }]);
      await act(async () =>
        fake.replyTo("settings.update", {
          outcome: "error",
          code: "invalid_params",
          message: "refused",
        }),
      );
      expect(screen.getByRole("alert").textContent).toMatch(/refused/);
      expect(access().getAttribute("aria-disabled")).not.toBe("true");
      fireEvent.click(answer());
      expect(fake.requests.at(-1)?.params).toEqual({ agentAnswerScope: "any" });
      await act(async () => fake.replyTo("settings.update", result({})));
      expect(answer().getAttribute("aria-checked")).toBe("false");
      act(() =>
        fake.changed(1, "e1", 1, 2, [
          {
            ...settings,
            seq: 2,
            data: { ...settings.data, agentSettingsAccess: "widened", agentAnswerScope: "any" },
          },
        ]),
      );
      for (const el of [access(), answer()]) expect(el.getAttribute("aria-checked")).toBe("true");
      fireEvent.click(access());
      fireEvent.click(answer());
      expect(updates(fake).slice(-2)).toEqual([
        { agentSettingsAccess: "default" },
        { agentAnswerScope: "started" },
      ]);
      act(() => fake.setState({ state: "connecting", ...onLocal }));
      expect(answer().getAttribute("aria-disabled")).toBe("true");
    });
  });

  describe("agent defaults", () => {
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
      titleWriter: TitleWriter | null = null,
    ) {
      const settings = { ...sampleSettings, newSessionAgent: set, agentPreferences, titleWriter };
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
      act(() => openSettings("sessions"));
      return within(await screen.findByRole("group", { name: "Sessions" }));
    }

    const writers = [
      agent("claudecode", "Claude Code", { canWriteTitles: false }),
      agent("codex", "Codex", { canWriteTitles: true }),
      agent("offline", "Offline", { canWriteTitles: true, state: "missing" }),
      agent("older", "Older"),
    ];
    const writerPopup = () => within(screen.getByRole("dialog", { name: "Written by" }));
    const each = "Each session's agent";

    function renderWriters(
      remoteWriter: TitleWriter | null,
      localWriter: TitleWriter | null = null,
    ) {
      const local = createMockSource({ projects: [], sessions: [] }, { agents: writers });
      const remote = createMockSource(
        { projects: [], sessions: [] },
        {
          agents: [
            agent("claudecode", "Harbor agent", { canWriteTitles: false }),
            agent("codex", "Codex", { canWriteTitles: true, state: "missing" }),
            agent("remote", "Remote writer", {
              canWriteTitles: true,
              state: "signed-out",
              message: "Sign in again.",
            }),
          ],
        },
      );
      const state: SourceState = {
        ...local.getState()!,
        machines: [
          {
            id: "local",
            name: "desk",
            kind: "local",
            active: true,
            connection: local.getConnection(),
            settings: { ...sampleSettings, titleWriter: localWriter },
            archivedCount: 0,
          },
          {
            id: "remote",
            name: "harbor",
            kind: "ssh",
            active: true,
            connection: remote.getConnection(),
            settings: {
              ...sampleSettings,
              titleWriter: remoteWriter,
            },
            archivedCount: 0,
          },
        ],
      };
      local.getState = () => state;
      local.forMachine = (id) => (id === "local" ? local : remote);
      render(
        <SourceProvider source={local}>
          <TitleWriterSetting />
        </SourceProvider>,
      );
      return { local, remote };
    }

    test("the model API is chosen independently of setup and never appears as the session agent", async () => {
      const { user, update } = app(null, writers);
      const page = await settingsPage();
      await user.click(await page.findByRole("button", { name: `Written by, ${each}` }));
      await user.click(writerPopup().getByRole("button", { name: "Model by API key" }));
      expect(update).toHaveBeenLastCalledWith({ titleWriter: "api" });
      await user.keyboard("{Escape}");
      expect(page.getByRole("button", { name: "Written by, Model by API key" })).toBeTruthy();
      expect(page.getByText("Set up the model by API key.").getAttribute("role")).toBe("status");
    });

    const clickButton = async (name: string) =>
      fireEvent.click(
        await waitFor(() => {
          const button = screen.getByRole<HTMLButtonElement>("button", { name });
          expect(button.disabled).toBe(false);
          return button;
        }),
      );
    const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
    const typeField = (name: string, value: string) =>
      fireEvent.change(field(name), { target: { value } });
    const address = "https://models.example.test/v1";
    const endpoint = { kind: "anthropic", address } as const;

    test("speech can use a tested API model and return to following Written by", async () => {
      const { source, user, update } = app(null, writers);
      await act(async () => {
        await source.updateSettings({ titleApi: { kind: "openai", address, model: "one" } });
      });
      const page = await settingsPage();
      const check = vi.spyOn(source, "checkTitleApi");
      await user.click(
        await page.findByRole("button", { name: /Clean-up model, Follow Written by/ }),
      );
      const menu = within(screen.getByRole("dialog", { name: "Clean-up model" }));
      await user.click(menu.getByRole("button", { name: "Model by API key" }));
      await user.keyboard("{Escape}");
      typeField("Model", "two");
      await clickButton("Test");
      await screen.findByText("two responded.");
      expect(check).toHaveBeenCalledExactlyOnceWith({ model: "two" });
      await clickButton("Save");
      expect(update).toHaveBeenLastCalledWith({ dictationWriter: { api: true, model: "two" } });
      await user.click(await screen.findByRole("button", { name: "Follow Written by" }));
      expect(update).toHaveBeenLastCalledWith({ dictationWriter: null });
      expect(
        page.getByRole("button", { name: /Git writing model, Follow Written by/ }),
      ).toBeTruthy();
    });

    test("removing the key elsewhere updates the open Sessions page", async () => {
      const settings = (seq: number, titleKeySet: boolean) =>
        ({
          kind: "settings",
          id: "machine",
          seq,
          data: {
            ...sampleSettings,
            titleWriter: "api",
            titleApi: { ...endpoint, model: "sample" },
            titleKeySet,
          },
        }) as const;
      const { source, fake } = await liveSource({ entities: [settings(1, true)] });
      renderApp({ source });
      const page = await settingsPage();
      await act(async () =>
        fake.replyTo("titleApi.state", result({ keySet: true, canWriteTitles: true })),
      );
      await page.findByText(/Key set\./);
      act(() => fake.changed(1, "e1", 1, 2, [settings(2, false)]));
      await act(async () =>
        fake.replyTo("titleApi.state", result({ keySet: false, canWriteTitles: false })),
      );
      expect(page.getByText(/Anthropic needs a key/)).toBeTruthy();
      expect(page.getByText(/Key not set/)).toBeTruthy();
    });

    test("checking the draft keeps the key in the field until Save and fills searchable models", async () => {
      const { update, source, user } = app(null, writers);
      await settingsPage();
      await clickButton("Set up…");
      await clickButton("Anthropic");
      typeField("Address", "http://models.example.test");
      expect(screen.getByRole("alert").textContent).toContain("Use HTTPS (or HTTP on loopback)");
      typeField("Address", address);
      typeField("Model", "proposed");
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
      typeField("Model", "");
      await clickButton("Check");
      expect((await screen.findByRole("alert")).textContent).toBe("Anthropic needs a key.");
      await clickButton("Add key");
      const input = field("API key");
      expect(input.type).toBe("password");
      typeField("API key", "sample-key");
      expect(document.body.innerHTML).not.toContain("sample-key");
      await clickButton("Check");
      await screen.findByText(/2 models found/);
      expect(input.value).toBe("sample-key");
      expect(await source.titleApiState()).toMatchObject({ value: { keySet: false } });
      await user.type(field("Model"), "lar");
      expect(screen.queryByRole("option", { name: "sample-small" })).toBeNull();
      await user.click(await screen.findByRole("option", { name: "sample-large" }));
      expect(field("Model").value).toBe("sample-large");
      expect(update).not.toHaveBeenCalled();
      await clickButton("Save");
      expect(update).toHaveBeenCalledExactlyOnceWith({
        titleApi: { ...endpoint, model: "sample-large" },
      });
      await waitFor(async () =>
        expect(await source.titleApiState()).toMatchObject({ value: { keySet: true } }),
      );
      expect(input.value).toBe("");
      expect(JSON.stringify(source.getState())).not.toContain("sample-key");
    });

    test("Anthropic alone reports the missing key and a ready API has no status on the writer line", async () => {
      const { source } = app(null, writers, undefined, "api");
      await source.updateSettings({ titleApi: { ...endpoint, model: "sample" } });
      const page = await settingsPage();
      expect((await page.findByText(/Anthropic needs a key/)).getAttribute("role")).toBe("status");
      await clickButton("Edit…");
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
      await clickButton("Add key");
      typeField("API key", "sample-key");
      await clickButton("Save");
      await page.findByText(/Key set\./);
      expect(page.getByText(/Session text goes to/).hasAttribute("role")).toBe(false);
    });

    test.each(["reconnected", "empty field"])(
      "a saved connection reports a skipped key step: %s",
      async (reason) => {
        const { source, update } = app(null, writers);
        const setKey = vi.spyOn(source, "setTitleKey");
        const save = source.updateSettings.bind(source);
        const pending = deferred<Outcome<void>>();
        update.mockReturnValueOnce(pending.promise);
        await settingsPage();
        await clickButton("Set up…");
        await clickButton("Local");
        typeField("Model", "sample");
        await clickButton("Add key");
        typeField("API key", "sample-key");
        await clickButton("Save");
        await act(async () => {
          pending.resolve(await save(update.mock.calls[0]![0]));
          if (reason === "reconnected")
            vi.spyOn(source, "getConnection").mockReturnValue({ ...source.getConnection() });
          else field("API key").value = "";
        });
        expect((await screen.findByRole("alert")).textContent).toContain(
          "connection was saved, but the key was not",
        );
        expect(setKey).not.toHaveBeenCalled();
      },
    );

    test("an echoed check failure never displays the key and an address edit clears the field", async () => {
      const { source } = app(null, writers);
      vi.spyOn(source, "checkTitleApi").mockResolvedValue(failed("Refused sample-key"));
      await settingsPage();
      await clickButton("Set up…");
      await clickButton("Local");
      await clickButton("Add key");
      const input = field("API key");
      typeField("API key", "sample-key");
      await clickButton("Check");
      expect((await screen.findByRole("alert")).textContent).toBe("Could not check the model API.");
      expect(document.body.innerHTML).not.toContain("sample-key");
      expect(input.value).toBe("sample-key");
      typeField("Address", address);
      expect(input.value).toBe("");
    });

    test("changing an OpenAI-compatible address explains the removed key on the row and in the form", async () => {
      const { source } = app(null, writers);
      const api = { ...endpoint, kind: "openai" as const, model: "sample" };
      await source.updateSettings({ titleApi: api });
      await source.setTitleKey({ kind: api.kind, address, key: "sample-key" });
      const page = await settingsPage();
      await clickButton("Edit…");
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
      await clickButton("Local");
      await clickButton("Save");
      await clickButton("Save changes");
      await page.findByText(/deleted the saved key/);
      await clickButton("Edit…");
      const form = within(screen.getByRole("dialog", { name: /Model by API key on/ }));
      expect(form.getByText(/deleted the saved key/)).toBeTruthy();
      typeField("Model", "sample-large");
      await clickButton("Save");
      await page.findByText(/Key not set\./);
      expect(page.queryByText(/deleted the saved key/)).toBeNull();
    });

    test("a typed model and connection are saved before the key, changing the address warns and removing needs confirmation", async () => {
      const { update, source } = app(null, writers, undefined, "api");
      const setKey = vi.spyOn(source, "setTitleKey");
      await settingsPage();
      await clickButton("Set up…");
      await clickButton("Anthropic");
      typeField("Address", address);
      typeField("Model", "private/sample");
      await clickButton("Add key");
      typeField("API key", "sample-key");
      expect(setKey).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      await clickButton("Save");
      await screen.findByRole("button", { name: "Written by, Model by API key · private/sample" });
      expect(setKey).toHaveBeenCalledExactlyOnceWith({ ...endpoint, key: "sample-key" });
      expect(update).toHaveBeenCalledBefore(setKey);
      expect(document.body.innerHTML).not.toContain("sample-key");
      expect(JSON.stringify(source.getState())).not.toContain("sample-key");
      await clickButton("Edit…");
      expect(screen.getByText("Key set")).toBeTruthy();
      typeField("Address", `${address}/other`);
      await clickButton("Save");
      expect(screen.getByRole("alert").textContent).toContain("deletes the saved key");
      expect(update).toHaveBeenCalledTimes(1);
      await clickButton("Save changes");
      await screen.findByText(/Anthropic needs a key/);
      await clickButton("Edit…");
      expect(screen.getByText("Key not set")).toBeTruthy();
      await clickButton("Remove connection…");
      expect(screen.getByRole("alert").textContent).toContain("also deletes its key");
      expect(update).toHaveBeenCalledTimes(2);
      await clickButton("Remove connection");
      expect(update).toHaveBeenLastCalledWith({ titleApi: null });
      await screen.findByRole("button", { name: `Written by, ${each}` });
      expect(source.getState()?.settings?.titleWriter).toBeNull();
    });

    test("a refused save does not send the key and cancelling clears the password", async () => {
      const { source, update } = app(null, writers);
      const setKey = vi.spyOn(source, "setTitleKey");
      const pending = deferred<Outcome<void>>();
      update.mockReturnValueOnce(pending.promise);
      await settingsPage();
      await clickButton("Set up…");
      await clickButton("Local");
      typeField("Model", "sample");
      await clickButton("Add key");
      const input = field("API key");
      typeField("API key", "sample-key");
      await clickButton("Save");
      expect(setKey).not.toHaveBeenCalled();
      pending.resolve(failed("Not saved."));
      await screen.findByText("Not saved.");
      await clickButton("Cancel");
      expect(input.value).toBe("");
      expect(setKey).not.toHaveBeenCalled();
    });

    test("replacing or removing a key without editing the connection waits for Save", async () => {
      const { source, update } = app(null, writers);
      await source.updateSettings({ titleApi: { ...endpoint, model: "sample" } });
      await source.setTitleKey({ ...endpoint, key: "first" });
      const replace = vi.spyOn(source, "setTitleKey");
      const remove = vi.spyOn(source, "removeTitleKey");
      await settingsPage();
      await clickButton("Edit…");
      await clickButton("Replace key");
      typeField("API key", "second");
      expect(replace).not.toHaveBeenCalled();
      await clickButton("Save");
      expect(replace).toHaveBeenCalledExactlyOnceWith({ ...endpoint, key: "second" });
      await clickButton("Edit…");
      await clickButton("Remove key");
      expect(remove).not.toHaveBeenCalled();
      await clickButton("Save");
      expect(remove).toHaveBeenCalledOnce();
      expect(update).toHaveBeenCalledOnce();
      await screen.findByText(/Key not set. Add a key/);
    });

    test("mixed writers show the missing connection on its own machine and edit only the named machine", async () => {
      const { local, remote } = renderWriters("api");
      const other = vi.spyOn(remote, "updateSettings");
      const otherKey = vi.spyOn(remote, "setTitleKey");
      expect(screen.getByText(/harbor: Model by API key — Set up/)).toBeTruthy();
      await clickButton("Set up…");
      expect(screen.getByRole("dialog", { name: "Model by API key on desk" })).toBeTruthy();
      typeField("Address", address);
      typeField("Model", "example");
      await clickButton("Add key");
      typeField("API key", "sample-key");
      await clickButton("Save");
      await waitFor(async () =>
        expect(await local.titleApiState()).toMatchObject({ value: { keySet: true } }),
      );
      expect(other).not.toHaveBeenCalled();
      expect(otherKey).not.toHaveBeenCalled();
    });

    test("matching writers identify the machine shown and warn only about the other machine if it cannot run", async () => {
      const writer = { agent: "codex", model: null, thinkingLevel: null };
      renderWriters(writer, writer);
      expect(screen.getByText(/Shown for desk\./)).toBeTruthy();
      expect(screen.queryByText(/Choices are from /)).toBeNull();
      const problem = await screen.findByText("Codex cannot run on harbor: not installed.");
      expect(screen.getAllByRole("status")).toEqual([problem]);
    });

    test("mixed writers offer the displayed machine's agents and announce only the connection with a problem", async () => {
      renderWriters({ agent: "claudecode", model: null, thinkingLevel: null });
      expect(screen.queryByText(/Shown for /)).toBeNull();
      expect(screen.getByText(/Choices are from desk\./)).toBeTruthy();
      expect(screen.getByText(`desk: ${each}`)).toBeTruthy();
      const problem = await screen.findByText("harbor: Harbor agent — cannot write titles.");
      expect(screen.getAllByRole("status")).toEqual([problem]);
      fireEvent.click(screen.getByRole("button", { name: "Written by, Mixed" }));
      expect(await writerPopup().findByRole("button", { name: "Offline" })).toBeTruthy();
      expect(writerPopup().queryByRole("button", { name: "Remote writer" })).toBeNull();
    });

    test("a mixed writer keeps the saved value and reports the affected machine's message", async () => {
      renderWriters({ agent: "remote", model: "large", thinkingLevel: null });
      expect((await screen.findByRole("status")).textContent).toBe(
        "harbor: Remote writer · large — cannot run: Sign in again.",
      );
    });

    test.each([
      ["signed-out", "signed out."],
      ["ready", null],
    ] as const)(
      "the title writer status reflects whether a %s agent can run",
      async (state, reason) => {
        const source = createMockSource(
          {
            projects: [],
            sessions: [],
            settings: {
              ...sampleSettings,
              titleWriter: { agent: "codex", model: null, thinkingLevel: null },
            },
          },
          { agents: [agent("codex", "Codex", { canWriteTitles: true, state })], models },
        );
        render(
          <SourceProvider source={source}>
            <TitleWriterSetting />
          </SourceProvider>,
        );
        await screen.findByRole("button", { name: "Written by, Codex" });
        if (reason)
          expect(screen.getByRole("status").textContent).toBe(
            `Codex cannot run on this server: ${reason}`,
          );
        else expect(screen.queryByRole("status")).toBeNull();
      },
    );

    test("a writer without models has no model search", async () => {
      const { user } = app(
        null,
        writers,
        {},
        { agent: "offline", model: null, thinkingLevel: null },
      );
      const page = await settingsPage();
      await user.click(await page.findByRole("button", { name: "Written by, Offline" }));
      expect(writerPopup().queryByRole("searchbox")).toBeNull();
    });

    test("the title writer offers only capable agents and saves explicit choices without fast mode", async () => {
      const { user, update } = app(null, writers, { codex: { startWith: "large" } });
      const page = await settingsPage();
      const trigger = await page.findByRole("button", { name: `Written by, ${each}` });
      expect(page.queryByText(/Shown for /)).toBeNull();
      await user.click(trigger);
      let dialog = writerPopup();
      await dialog.findByRole("button", { name: "Codex" });
      expect(dialog.getAllByRole("button").map((button) => button.textContent)).toEqual([
        each,
        "Model by API key",
        "Codex",
        "Offline",
      ]);
      expect(dialog.queryByRole("searchbox")).toBeNull();
      await user.click(dialog.getByRole("button", { name: "Codex" }));
      const own = { agent: "codex", model: null, thinkingLevel: null };
      expect(update).toHaveBeenLastCalledWith({ titleWriter: own });
      const model = await dialog.findByRole("button", { name: "Large Default" });
      expect(trigger.textContent).toBe("Codex");
      expect(trigger.getAttribute("aria-label")).toBe("Written by, Codex");
      expect(
        within(trigger.parentElement!).queryByRole("button", { name: /^Effort, / }),
      ).toBeNull();
      await user.click(model);
      expect(update).toHaveBeenLastCalledWith({ titleWriter: { ...own, model: "large" } });
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Written by" })).toBeNull());
      await user.click(trigger);
      dialog = writerPopup();
      expect(dialog.queryByRole("button", { name: "Fast mode" })).toBeNull();
      const effort = within(trigger.parentElement!).getByRole("button", { name: /^Effort, / });
      await user.click(effort);
      expect(screen.queryByRole("button", { name: "Fast mode" })).toBeNull();
      effort.focus();
      await user.keyboard("{ArrowRight}");
      expect(update).toHaveBeenLastCalledWith({
        titleWriter: { agent: "codex", model: "large", thinkingLevel: "high" },
      });
      expect(trigger.textContent).toBe("Codex · Large");
      expect(effort.textContent).toBe("High");
      await user.click(trigger);
      dialog = writerPopup();
      expect(trigger.getAttribute("aria-label")).toBe("Written by, Codex · Large High");
      await user.click(dialog.getByRole("button", { name: "Agent's own choice" }));
      expect(update).toHaveBeenLastCalledWith({ titleWriter: own });
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Written by" })).toBeNull());
      await user.click(trigger);
      dialog = writerPopup();
      await user.click(dialog.getByRole("button", { name: each }));
      expect(update).toHaveBeenLastCalledWith({ titleWriter: null });
    });

    test("keeps a stored writer that is not listed until replaced", async () => {
      const name = "unknown";
      const writer = { agent: name, model: null, thinkingLevel: null };
      const { user, update } = app(null, writers, {}, writer);
      const page = await settingsPage();
      expect(await page.findByText(`${name} — cannot write titles.`)).toBeTruthy();
      expect(update).not.toHaveBeenCalled();
      await user.click(page.getByRole("button", { name: `Written by, ${name}` }));
      await user.click(writerPopup().getByRole("button", { name: each }));
      expect(update).toHaveBeenCalledExactlyOnceWith({ titleWriter: null });
    });

    test("a title writer refusal shows the error and restores the saved choice", async () => {
      const { user, update } = app(null, writers);
      const message = "This agent cannot write titles.";
      update.mockResolvedValueOnce(failed(message));
      const page = await settingsPage();
      await user.click(await page.findByRole("button", { name: `Written by, ${each}` }));
      await user.click(await writerPopup().findByRole("button", { name: "Codex" }));
      await user.keyboard("{Escape}");
      expect(await page.findByText(message)).toBeTruthy();
      expect(page.getByRole("button", { name: `Written by, ${each}` })).toBeTruthy();
    });

    async function send(user: User, text: string) {
      await user.click(screen.getByRole("textbox", { name: "Message" }));
      await user.paste(text);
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
      expect(page.getByText(/Chosen automatically/)).toBeTruthy();
      expect(page.queryByRole("button", { name: "Use automatic" })).toBeNull();
      await user.click(trigger);
      expect(popup().queryByRole("button", { name: "Ultracode" })).toBeNull();
      expect(popup().queryByRole("group", { name: "Permissions" })).toBeNull();
      await user.click(popup().getByRole("button", { name: "Opus Default" }));
      expect(update).toHaveBeenLastCalledWith({
        newSessionAgent: { agent: "claudecode", model: "opus", thinkingLevel: null, fast: false },
        scope: "everywhere",
      });
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "Agent and model" })).toBeNull(),
      );
      await user.click(trigger);
      await user.click(within(trigger.parentElement!).getByRole("button", { name: /^Effort, / }));
      await user.click(screen.getByRole("button", { name: "Fast mode" }));
      expect(update).toHaveBeenLastCalledWith({
        newSessionAgent: { agent: "claudecode", model: "opus", thinkingLevel: null, fast: true },
        scope: "everywhere",
      });
    });

    test("a session starts with what is set, a pick stays for the next one, and Use automatic clears the setting", async () => {
      const { user, start, update } = app(small);
      await user.click(await picker(/Agent and model, Codex Small High/));
      expect(popup().getByRole("button", { name: "Small" }).getAttribute("aria-pressed")).toBe(
        "true",
      );
      expect(popup().queryByRole("button", { name: "Model by API key" })).toBeNull();
      expect(popup().getByRole("button", { name: "Large Default" })).toBeTruthy();
      await user.keyboard("{Escape}");
      await send(user, "First");
      expect(start).toHaveBeenLastCalledWith(
        expect.objectContaining({
          agent: "codex",
          model: "small",
          thinkingLevel: "high",
          fast: true,
        }),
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
      expect(await picker(/Agent and model, Claude Code Sonnet/)).toBeTruthy();
      const page = await settingsPage();
      await page.findByRole("button", { name: /Agent and model, Codex Small High/ });
      expect(page.queryByText(/Chosen automatically/)).toBeNull();
      await user.click(page.getByRole("button", { name: "Use automatic" }));
      expect(update).toHaveBeenCalledExactlyOnceWith({
        newSessionAgent: null,
        scope: "everywhere",
      });
      expect(await page.findByText(/Chosen automatically/)).toBeTruthy();
      expect(page.queryByRole("button", { name: "Use automatic" })).toBeNull();
    });

    test("a new schedule starts from what is set, and a pick replaces it", async () => {
      const { user, source } = app(small);
      const write = vi.spyOn(source.schedules!, "write");
      act(() => showView({ kind: "schedules", machine: "local" }));
      await user.click(await screen.findByRole("button", { name: "Blank automation" }));
      const set = await screen.findByRole(
        "button",
        { name: /^Agent and model, Codex Small High/ },
        { timeout: 3000 },
      );
      expect(within(set.parentElement!).getByLabelText("Fast mode")).toBeTruthy();
      await user.click(screen.getByLabelText("Name"));
      await user.paste("Nightly");
      await user.click(screen.getByLabelText(/Prompt/));
      await user.paste("Report");
      await user.click(screen.getByRole("button", { name: "Save" }));
      expect(write.mock.lastCall?.[2]).toMatchObject({
        target: { agent: "codex", model: "small", thinkingLevel: "high", fast: true },
      });
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "New automation" })).toBeNull(),
      );
      await user.click(screen.getByRole("button", { name: "New automation" }));
      await user.click(await screen.findByRole("menuitem", { name: "Blank automation" }));
      await user.click(await picker(/^Agent and model, Codex Small High/));
      await user.click(await popup().findByRole("button", { name: /^Large/ }));
      expect(await picker(/^Agent and model, Codex Large High/)).toBeTruthy();
    });
  });
});

describe("Sessions page", () => {
  async function openSessions(source: MockSource) {
    const rendered = renderApp({ source });
    act(() => openSettings("sessions"));
    const dialog = await screen.findByRole("group", { name: "Sessions" });
    const group = within(dialog).getByRole("region", { name: "New sessions" });
    return { ...rendered, dialog, group };
  }

  const mode = (group: HTMLElement) => within(group).getByRole("combobox", { name: "Permissions" });

  test("skills in slash suggestions can be turned off in Messages on this device", async () => {
    const { user } = renderApp();
    act(() => openSettings("sessions"));
    const toggle = await screen.findByRole("switch", { name: "Show skills in slash suggestions" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await user.click(toggle);
    expect(readSavedSetting("composer.showSkillsInSlash")).toBe(false);
    expect(screen.getByText(/use \+ → Skills/)).toBeTruthy();
  });

  test("Return sends by default and the choice shows how to send on a Mac", async () => {
    const { user } = renderApp({ desktop: { platform: "macos" } });
    act(() => openSettings("sessions"));
    const key = await screen.findByRole("combobox", { name: "Return key" });
    expect(key.textContent).toBe("Sends the message");
    await user.click(key);
    await user.click(await screen.findByRole("option", { name: "Starts a new line" }));
    expect(readSavedSetting("composer.returnKey")).toBe("newline");
    expect(screen.getByText("Press Cmd+Enter to send")).toBeTruthy();
    await user.click(key);
    await user.click(await screen.findByRole("option", { name: "Sends the message" }));
    expect(readSavedSetting("composer.returnKey")).toBe("send");
  });

  test("Permissions follows the agent and model, lists the four modes, and shows a choice once the source reports it", async () => {
    const source = createMockSource({
      projects: [],
      sessions: [],
      settings: { ...sampleSettings, defaultPermissionMode: "accept-edits" },
    });
    const real = source.updateSettings.bind(source);
    const update = vi.spyOn(source, "updateSettings");
    let release = () => {};
    update.mockImplementation(
      (change) =>
        new Promise((resolve) => {
          release = () => void real(change).then(resolve);
        }),
    );
    const { user, dialog, group } = await openSessions(source);
    expect(
      within(dialog)
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual([
      "New sessions",
      "Folder approvals",
      "Sending",
      "Messages",
      "Snooze",
      "Archive",
      "When a limit stops an agent",
      "Titles and branch names",
      "Updates",
      "Power",
    ]);
    expect(within(group).getByText("What a new session may do without asking")).toBeTruthy();
    expect(within(group).queryByText(/to change this setting/)).toBeNull();
    expect(within(dialog).queryByRole("combobox", { name: "Applies to" })).toBeNull();
    expect(mode(group).textContent).toBe("Accept edits");
    await user.click(mode(group));
    await screen.findByRole("listbox");
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Ask for everything",
      "Accept edits",
      "Auto",
      "Full access",
    ]);
    await user.click(screen.getByRole("option", { name: "Auto" }));
    expect(update).toHaveBeenCalledWith({ defaultPermissionMode: "auto" });
    expect(mode(group).hasAttribute("disabled")).toBe(true);
    expect(mode(group).textContent).toBe("Accept edits");
    await act(async () => release());
    await waitFor(() => expect(mode(group).textContent).toBe("Auto"));
    expect(mode(group).hasAttribute("disabled")).toBe(false);
    act(() => source.put({ settings: { ...sampleSettings, defaultPermissionMode: "plan" } }));
    expect(mode(group).textContent).toBe("plan");
  });

  test("inactivity needs a current preview, accepts zero, and cancels without writing", async () => {
    const source = createMockSource({ projects: [project("p1")], sessions: [] });
    const stale = deferred<Outcome<number>>();
    const preview = vi
      .spyOn(source, "previewArchive")
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(failed("Computer offline"));
    const write = vi.spyOn(source, "updateSettings");
    const { user } = renderApp({ source });
    await act(async () => openSettings("sessions"));
    const enable = screen.getByRole("switch", { name: "Archive inactive sessions" });
    const days = () => screen.getByRole("textbox", { name: "Days without activity" });
    await user.click(enable);
    expect(preview).toHaveBeenCalledWith({
      archiveInactive: true,
      archiveIdleDays: 7,
      archiveKeepPullRequests: false,
    });
    for (const value of ["0", "1.5", "366", ""]) {
      fireEvent.change(days(), { target: { value } });
      expect(screen.getByText("Enter a whole number from 1 to 365.")).toBeTruthy();
    }
    expect(preview).toHaveBeenCalledTimes(1);
    fireEvent.change(days(), { target: { value: "10" } });
    expect(await screen.findByText(/Computer offline/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await act(async () => stale.resolve({ ok: true, value: 99 }));
    expect(screen.getByText("0 sessions would move to Archived now.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(enable.getAttribute("aria-checked")).toBe("false");
    await user.click(enable);
    await user.click(screen.getByRole("switch", { name: "Keep sessions with pull requests" }));
    expect(write).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(write).toHaveBeenLastCalledWith({
      archiveInactive: true,
      archiveIdleDays: 7,
      archiveKeepPullRequests: true,
    });
    await user.click(
      screen.getByRole("switch", { name: "Archive when a pull request closes without merging" }),
    );
    expect(write).toHaveBeenLastCalledWith({ archiveOnClose: true });
  });

  test("a server with only merge support gets no inactivity controls or requests", async () => {
    const source = createMockSource({ projects: [project("p1")], sessions: [] });
    const preview = vi.spyOn(source, "previewArchive");
    vi.spyOn(source, "getConnection").mockReturnValue({
      source: "server",
      state: connectedState(1, undefined, ["archive-after-merge"]),
      machine: "local",
      live: true,
      tooOld: false,
    });
    renderApp({ source });
    await act(async () => openSettings("sessions"));
    expect(screen.queryByText("Archive inactive sessions")).toBeNull();
    expect(screen.queryByText(/closes without merging/)).toBeNull();
    expect(preview).not.toHaveBeenCalled();
  });

  test("a computer can archive after a merge only when it offers the setting", async () => {
    const source = createMockSource({ projects: [project("p1")], sessions: [] });
    const write = vi.spyOn(source, "updateSettings");
    const { user } = renderApp({ source });
    await act(async () => openSettings("sessions"));
    const name = "Archive a session after its pull request was merged";
    for (const [label, value] of [
      ["At once", "now"],
      ["After a day", "day"],
      ["After a week", "week"],
      ["Off", "off"],
    ]) {
      await user.click(screen.getByRole("combobox", { name }));
      await user.click(await screen.findByRole("option", { name: label }));
      expect(write).toHaveBeenLastCalledWith({ archiveAfterMerge: value });
    }
    act(() => source.put({ settings: { ...sampleSettings, archiveAfterMerge: undefined } }));
    expect(screen.queryByText(name)).toBeNull();
  });

  test("the limit switches and Suggest the next message each save on their own, and a failed write shows", async () => {
    const source = createMockSource({ projects: [project("p1")], sessions: [session("abc")] });
    const pending = deferred<Outcome<void>>();
    const write = vi.spyOn(source, "updateSettings").mockReturnValueOnce(pending.promise);
    const { user } = renderApp({ source });
    await act(async () => openSettings("sessions"));
    const page = within(screen.getByRole("group", { name: "Sessions" }));
    expect(page.getByRole("heading", { name: "When a limit stops an agent" })).toBeTruthy();
    const continuation = page.getByRole("switch", { name: "Continue when the limit resets" });
    const snooze = page.getByRole("switch", { name: "Snooze the session until then" });
    expect(continuation.getAttribute("aria-checked")).toBe("false");
    await user.click(continuation);
    expect(continuation.getAttribute("aria-disabled")).toBe("true");
    await user.click(snooze);
    expect(snooze.getAttribute("aria-checked")).toBe("true");
    expect(write.mock.calls).toEqual([
      [{ continueAfterLimit: true, scope: "everywhere" }],
      [{ snoozeUntilLimit: true, scope: "everywhere" }],
    ]);
    await act(async () => pending.resolve(failed("Write failed")));
    expect(page.getByText("Write failed")).toBeTruthy();
    await user.click(continuation);
    expect(continuation.getAttribute("aria-checked")).toBe("true");
    expect(page.queryByText("Write failed")).toBeNull();
    const suggest = page.getByRole("switch", { name: "Suggest the next message" });
    expect(suggest.getAttribute("aria-checked")).toBe("true");
    expect(page.getByText(/Codex uses a little of your usage for each/u)).toBeTruthy();
    expect(page.getByText("Up to three times in a row")).toBeTruthy();
    await user.click(suggest);
    expect(write).toHaveBeenLastCalledWith({ promptSuggestions: false, scope: "everywhere" });
    const awake = page.getByRole("switch", { name: "Keep awake while an agent works" });
    expect(awake.getAttribute("aria-checked")).toBe("true");
    await user.click(awake);
    expect(write).toHaveBeenLastCalledWith({ keepAwake: false });
  });
});
