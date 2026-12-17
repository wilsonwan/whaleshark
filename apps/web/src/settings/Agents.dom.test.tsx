import type { NewSessionAgent } from "@whaleshark/protocol";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import { readEvent, readOutcome } from "../desktop/server";
import { showView } from "../history/history";
import { noCapabilities, type Agent, type Model } from "../sessions/data";
import { createMockSource, sampleSettings, type MockSource } from "../sessions/mock";
import { failed, type Outcome } from "../sessions/project-actions";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { liveSource, onLocal, result } from "../test/server";
import { project, session } from "../test/sessions";
import { deferred } from "../test/agents";

describe("Agents and agent tools", () => {
  describe("Agent tools", () => {
    const settings = {
      kind: "settings",
      id: "machine",
      seq: 1,
      data: { ...sampleSettings, defaultPermissionMode: "auto" },
    } as const;
    const access = () => screen.getByRole("switch", { name: /propose changes/ });
    const answer = () => screen.getByRole("switch", { name: /answer ordinary/ });
    const updates = (fake: Awaited<ReturnType<typeof liveSource>>["fake"]) =>
      fake.requests.filter((r) => r.method === "settings.update").map((r) => r.params);

    async function open() {
      act(() => {
        runCommand(commandById("settings.agent-tools"));
      });
      await screen.findByRole("dialog", { name: "Agent tools" });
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
      for (const [index, field, max] of [
        [0, "subagentDepth", 8],
        [1, "subagentsRunning", 16],
        [2, "subagentFailures", 10],
      ] as const) {
        const input = inputs[index]!;
        fireEvent.change(input, { target: { value: String(max + 1) } });
        fireEvent.blur(input);
        expect(screen.getByRole("alert").textContent).toContain(`1 to ${max}`);
        fireEvent.change(input, { target: { value: String(max) } });
        await act(async () => {
          fireEvent.keyDown(input, { key: "Enter" });
          fireEvent.blur(input);
        });
        expect(save).toHaveBeenLastCalledWith({ [field]: max });
      }
      expect(save).toHaveBeenCalledTimes(3);
    });

    test("older servers show read-only defaults, then follow settings and report refusals", async () => {
      const source = createMockSource({ projects: [], sessions: [], settings: null });
      renderApp({ source });
      const fields = await open();
      expect(fields.every((i) => i.disabled && i.readOnly)).toBe(true);
      expect(screen.getAllByText(/Update the server on/)).toHaveLength(5);
      for (const control of screen.getAllByRole("switch")) {
        expect(control.getAttribute("aria-checked")).toBe("false");
        expect(control.getAttribute("aria-disabled")).toBe("true");
      }
      act(() => source.put({ settings: { ...sampleSettings, subagentDepth: 1 } }));
      const input = screen.getByRole<HTMLInputElement>("textbox", {
        name: "Maximum nesting depth",
      });
      expect(input.value).toBe("1");
      vi.spyOn(source, "updateSettings").mockResolvedValue(failed("Change refused"));
      fireEvent.change(input, { target: { value: "2" } });
      fireEvent.blur(input);
      expect((await screen.findByRole("alert")).textContent).toBe("Change refused");
      expect(input.value).toBe("1");
    });

    test("the server receives only the changed limit, pending edits wait and a reconnect discards drafts", async () => {
      const { source, fake } = await liveSource({ entities: [settings] });
      renderApp({ source });
      await open();
      const running = () =>
        screen.getByRole<HTMLInputElement>("textbox", {
          name: "Maximum running at once per session",
        });
      const failures = () =>
        screen.getByRole<HTMLInputElement>("textbox", {
          name: "Stop after this many failed starts in a row",
        });
      fireEvent.change(running(), { target: { value: "16" } });
      fireEvent.blur(running());
      expect(running().disabled).toBe(true);
      expect(updates(fake)).toEqual([{ subagentsRunning: 16 }]);
      await act(async () => {
        fake.changed(1, "e1", 1, 2, [
          {
            ...settings,
            seq: 2,
            data: { ...settings.data, subagentsRunning: 16, subagentFailures: 10 },
          },
        ]);
        fake.replyTo("settings.update", result({}));
      });
      expect(running().value).toBe("16");
      expect(failures().value).toBe("10");
      fireEvent.change(failures(), { target: { value: "7" } });
      act(() => fake.setState({ state: "connecting", ...onLocal }));
      expect(failures().disabled).toBe(true);
      expect(failures().value).toBe("10");
      expect(fake.waiting()).not.toContain("settings.update");
    });

    test("access follows the machine, sends one field, survives leaving the page and waits for reported values", async () => {
      const { source, fake } = await liveSource({ entities: [settings] });
      renderApp({ source });
      await open();
      expect(
        screen.getByText(/Every change needs your approval, even in full access/),
      ).toBeTruthy();
      expect(screen.getByText(/cannot answer themselves/)).toBeTruthy();
      expect(screen.getByText(/retrieve credentials/)).toBeTruthy();
      expect(document.body.textContent).not.toContain("personOnly");
      expect(fake.waiting()).not.toContain("settings.update");
      expect(access().getAttribute("aria-checked")).toBe("false");
      fireEvent.click(access());
      fireEvent.click(screen.getByRole("button", { name: "General" }));
      expect(screen.queryByRole("switch", { name: /propose changes/ })).toBeNull();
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

    test("unknown access values leave snapshots and changes readable without accepting invalid settings", async () => {
      const unknown = {
        kind: "settings",
        id: "machine",
        seq: 1,
        data: { ...sampleSettings, agentSettingsAccess: "future", agentAnswerScope: "any" },
      };
      const snapshot = (data: unknown) =>
        readOutcome("directory.subscribe", {
          outcome: "result",
          connection: 1,
          result: { epoch: "e1", seq: 1, reset: true, entities: [{ ...unknown, data }] },
        });
      const event = (data: unknown) =>
        readEvent({
          connection: 1,
          name: "directory.changed",
          data: { epoch: "e1", previous: 1, seq: 2, entities: [{ ...unknown, seq: 2, data }] },
        });
      const invalid = { ...unknown.data, subagentDepth: 99 };
      expect(snapshot(invalid)).toMatchObject({ outcome: "result", result: { entities: [] } });
      expect(event(invalid)).toMatchObject({ kind: "event", data: { entities: [] } });
      const reply = snapshot(unknown.data);
      if (reply.outcome !== "result") throw Error("Unknown access broke the snapshot");
      const { source, fake } = await liveSource({ entities: reply.result.entities });
      renderApp({ source });
      await open();
      function restrictive(control: HTMLElement) {
        expect(control.getAttribute("aria-checked")).toBe("false");
        expect(control.getAttribute("aria-disabled")).toBe("true");
        expect(screen.getByText(/Update the server on/)).toBeTruthy();
        fireEvent.click(control);
      }
      restrictive(access());
      expect(answer().getAttribute("aria-checked")).toBe("true");
      const changed = event({
        ...unknown.data,
        agentSettingsAccess: "widened",
        agentAnswerScope: "future",
      });
      if (changed?.kind !== "event" || changed.name !== "directory.changed")
        throw Error("Unknown access broke the event");
      act(() => fake.changed(1, "e1", 1, 2, changed.data.entities));
      restrictive(answer());
      expect(access().getAttribute("aria-checked")).toBe("true");
      expect(fake.waiting()).not.toContain("settings.update");
    });
  });

  describe("the agent for new sessions", () => {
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

    test.each([
      [
        "an agent that is not listed",
        { ...small, agent: "gone" },
        /^gone is not available on/,
        /Agent and model, Claude Code Opus/,
      ],
      [
        "an agent that cannot run",
        small,
        /^Codex cannot run on .*: Sign in first\./,
        /Agent and model, Codex Small High/,
      ],
    ])(
      "%s is named and kept, and New session starts with what it can",
      async (title, set, line, used) => {
        const signedOut = agent("codex", "Codex", {
          state: "signed-out",
          message: "Sign in first.",
        });
        const codex = title.endsWith("cannot run") ? signedOut : agent("codex", "Codex");
        const { source, update } = app(set, [agent("claudecode", "Claude Code"), codex]);
        expect(await picker(used)).toBeTruthy();
        const page = await settingsPage();
        expect(await page.findByText(line)).toBeTruthy();
        expect(update).not.toHaveBeenCalled();
        expect(source.getState()?.settings?.newSessionAgent).toEqual(set);
      },
    );

    test("a session starts with what is set, a pick is for one session, and Use automatic clears the setting", async () => {
      const { user, start, update } = app(small);
      await user.click(await picker(/Agent and model, Codex Small High/));
      expect(popup().getByRole("button", { name: "Small" }).getAttribute("aria-pressed")).toBe(
        "true",
      );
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
      expect(await picker(/Agent and model, Codex Small High/)).toBeTruthy();
      const page = await settingsPage();
      await page.findByRole("button", { name: /Agent and model, Codex Small High/ });
      expect(page.queryByText(/Chosen automatically/)).toBeNull();
      await user.click(page.getByRole("button", { name: "Use automatic" }));
      expect(update).toHaveBeenCalledExactlyOnceWith({ newSessionAgent: null });
      expect(await page.findByText(/Chosen automatically\./)).toBeTruthy();
      expect(page.queryByRole("button", { name: "Use automatic" })).toBeNull();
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
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "New automation" })).toBeNull(),
      );
      await user.click(screen.getByRole("button", { name: "New automation" }));
      await user.click(await screen.findByRole("menuitem", { name: "Blank automation" }));
      await user.click(await picker(/^Agent and model, Codex Small High/));
      await user.click(await popup().findByRole("button", { name: /^Large/ }));
      await user.keyboard("{Escape}");
      expect(await picker(/^Agent and model, Codex Large Low/)).toBeTruthy();
    });
  });
});

describe("Sessions page", () => {
  async function openSessions(source: MockSource) {
    const rendered = renderApp({ source });
    act(() => openSettings("sessions"));
    const dialog = await screen.findByRole("dialog", { name: "Sessions" });
    const group = within(dialog).getByRole("region", { name: "New sessions" });
    return { ...rendered, dialog, group };
  }

  const mode = (group: HTMLElement) =>
    within(group).getByRole("combobox", { name: "Default permission mode" });

  test("the default permission mode comes first, lists the four modes, and shows a choice once the source reports it", async () => {
    const source = createMockSource({
      projects: [],
      sessions: [],
      settings: { defaultPermissionMode: "accept-edits", defaultProjectTrust: "trusted" },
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
    ).toEqual(["New sessions", "Composer", "When a limit stops a turn"]);
    expect(
      within(group).getByText(
        "New sessions start in this mode, or in the nearest mode their agent offers.",
      ),
    ).toBeTruthy();
    expect(within(group).queryByText(/to change this setting/)).toBeNull();
    expect(dialog.textContent).toContain("Applies to this server");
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

  test("without settings from the source, the defaults on Sessions and Projects are disabled with a line", async () => {
    const source = createMockSource({ projects: [], sessions: [], settings: null });
    const { user, group } = await openSessions(source);
    expect(mode(group).hasAttribute("disabled")).toBe(true);
    expect(
      within(group).getAllByText("Update the server on this server to change this setting."),
    ).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Projects" }));
    const projects = await screen.findByRole("dialog", { name: "Projects" });
    const trustGroup = within(projects).getByRole("region", { name: "New projects" });
    expect(
      within(trustGroup)
        .getByRole("combobox", { name: "Default project trust" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(trustGroup).getByText("Update the server on this server to change this setting."),
    ).toBeTruthy();
  });

  test("the limit switches and Suggest next prompt each save on their own, and a failed write shows", async () => {
    const source = createMockSource({ projects: [project("p1")], sessions: [session("abc")] });
    const pending = deferred<Outcome<void>>();
    const write = vi.spyOn(source, "updateSettings").mockReturnValueOnce(pending.promise);
    const { user } = renderApp({ source });
    await act(async () => openSettings("sessions"));
    const page = within(screen.getByRole("dialog", { name: "Sessions" }));
    expect(page.getByRole("heading", { name: "When a limit stops a turn" })).toBeTruthy();
    const continuation = page.getByRole("switch", { name: "Continue after the limit resets" });
    const snooze = page.getByRole("switch", { name: "Snooze until the limit resets" });
    expect(continuation.getAttribute("aria-checked")).toBe("false");
    await user.click(continuation);
    expect(continuation.getAttribute("aria-disabled")).toBe("true");
    await user.click(snooze);
    expect(snooze.getAttribute("aria-checked")).toBe("true");
    expect(write.mock.calls).toEqual([
      [{ continueAfterLimit: true }],
      [{ snoozeUntilLimit: true }],
    ]);
    await act(async () => pending.resolve(failed("Write failed")));
    expect(page.getByText("Write failed")).toBeTruthy();
    await user.click(continuation);
    expect(continuation.getAttribute("aria-checked")).toBe("true");
    expect(page.queryByText("Write failed")).toBeNull();
    expect(page.getByRole("heading", { name: "Composer" })).toBeTruthy();
    const suggest = page.getByRole("switch", { name: "Suggest next prompt" });
    expect(suggest.getAttribute("aria-checked")).toBe("true");
    expect(page.getByText(/each suggestion counts toward usage/u)).toBeTruthy();
    expect(page.getByText(/for Codex each one is an extra small request/u)).toBeTruthy();
    await user.click(suggest);
    expect(write).toHaveBeenLastCalledWith({ promptSuggestions: false });
  });
});
