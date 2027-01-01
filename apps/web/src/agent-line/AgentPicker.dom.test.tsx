import { showSummaryRows } from "../test/summary";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { commandById } from "../commands";
import { type Agent, type Model, failed, ok, type Outcome } from "../sessions";
import {
  agentWith,
  allCapabilities,
  deferred,
  done,
  failure,
  openSession,
  sampleModels,
  startApp,
} from "../test/agents";
import {
  agentButton,
  chooseAgent,
  chooseModel,
  closePicker,
  effort,
  effortButton,
  shownMode,
  modelRows,
  openPicker,
  picker,
  pickerName,
} from "../test/composer-picker";
import { createMockSource, renderApp, sampleSettings } from "../test/app";
import { needing, project, session, T0 } from "../test/sessions";
import { listAgents, listModels } from "../new-session";
import { contextLevel, contextPercent, ringShare } from "./context";

const listed = () => waitFor(() => expect(pickerName()).toContain("Large model"));
const texts = () => modelRows().map((row) => row.text);
const chosen = () => modelRows().flatMap((row) => (row.chosen ? [row.text] : []));

const large = (extra: Partial<Model> = {}): Model => ({
  id: "large-2",
  name: "Large two",
  description: null,
  isDefault: false,
  levels: [
    { id: "low", name: "Low" },
    { id: "high", name: "High" },
  ],
  ...extra,
});

describe("the model and thinking pickers of a session", () => {
  test("a Copilot session without a stored window shows the default without selecting it", async () => {
    const { user } = startApp({
      features: ["copilot-options"],
      sessions: [session("a", { agent: "copilot", model: "large-2", state: "done" })],
      agents: [agentWith("copilot", allCapabilities)],
      models: {
        copilot: [
          large({
            defaultContextTier: "small",
            contextTiers: [
              { id: "small", tokens: 200000, extraCost: false },
              { id: "big", tokens: 1000000, extraCost: false },
            ],
          }),
        ],
      },
    });
    await openSession();
    await waitFor(() => expect(pickerName()).toContain("Large two"));
    expect(effortButton()?.textContent).not.toContain("1M");
    await user.click(effortButton()!);
    await user.click(await screen.findByRole("button", { name: "Context window" }));
    expect(screen.getByRole("button", { name: /1M tokens .*Default/ }).ariaPressed).toBe("false");
    expect(screen.getByRole("button", { name: /200K tokens/ }).ariaPressed).toBe("false");
  });

  test("a removed command shows its name or keeps the saved model on older servers", async () => {
    const { source } = startApp({
      sessions: [
        session("a", { agent: "acp123", model: "old" }),
        session("b", { agent: "acp456", model: "large" }),
      ],
      agents: [
        { ...agentWith("acp123", {}), name: "Pebble (removed)" },
        agentWith("acp456", allCapabilities),
      ],
      models: { acp456: sampleModels },
    });
    await openSession("b");
    await listed();
    source.listModels.mockResolvedValue(failed("Unavailable"));
    await act(async () => listModels(source, "acp456", "now"));
    source.listAgents.mockResolvedValue(ok([]));
    await act(async () => listAgents(source, true, true));
    expect(pickerName()).toContain("large");
    await openSession();
    expect(screen.getByPlaceholderText("Message Pebble (removed)")).toBeTruthy();
    expect(pickerName()).toContain("Pebble (removed)");
  });

  test("are absent for an agent that offers no models, which is not asked for any, and so is the context meter when it offers no context figure", async () => {
    showSummaryRows("context");
    const { user, source } = startApp({
      sessions: [
        session("a", { state: "done", model: "large", context: { used: 40, limit: 100 } }),
      ],
      agents: [
        agentWith("sample-ready", { ...allCapabilities, models: false, contextUsage: false }),
      ],
    });
    await openSession();
    await screen.findByRole("textbox", { name: "Message" });
    await act(async () => {});
    await openPicker(user);
    expect(modelRows()).toEqual([]);
    expect(screen.getByText("This agent uses its default model.")).toBeTruthy();
    expect(effortButton()).toBeNull();
    expect(source.listModels).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^Context: / })).toBeNull();
  });

  test("list each model with the default one marked and chosen, show the effort only for a model with levels, and switch while the agent works or needs the user", async () => {
    const { user, source } = startApp({ sessions: [session("a", { state: "done" })] });
    await openSession();
    await listed();
    expect(source.listModels).toHaveBeenCalledExactlyOnceWith("sample-ready");

    await openPicker(user);
    expect(texts()).toEqual(["Small model", "Large model Default"]);
    expect(chosen()).toEqual(["Large model Default"]);
    expect(effort()).toBe("Not set");
    act(() => source.put({ sessions: [session("a", { state: "done", model: "small" })] }));
    expect(effortButton()).toBeNull();
    act(() => source.put({ sessions: [session("a", { state: "done", model: "large" })] }));
    expect(effort()).toBe("Not set");
    act(() =>
      source.put({
        sessions: [session("a", { state: "done", model: "large", thinkingLevel: "high" })],
      }),
    );
    expect(effort()).toBe("High");
    expect(picker().textContent).toBe("Large model");

    act(() => source.put({ sessions: [session("a", { state: "done", model: "retired" })] }));
    expect(picker().textContent).toBe("retired");
    expect(texts()).toEqual(["Small model", "Large model Default"]);
    expect(chosen()).toEqual([]);

    act(() => source.put({ sessions: [session("a", { state: "working", model: "large" })] }));
    await chooseModel(user, "Small model");
    expect(source.setModel).toHaveBeenLastCalledWith("a", "small", null);
    act(() => source.put({ sessions: [needing("a", "approval", undefined, { model: "large" })] }));
    await waitFor(() => expect(picker().disabled).toBe(false));
    await chooseModel(user, "Small model");
    expect(source.setModel).toHaveBeenCalledTimes(2);
  });

  test("say that the models are read, and show the current one's id when that fails, with Try again reached from the keyboard", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large" })],
    });
    const pending = deferred<ReturnType<typeof failure>>();
    source.listModels.mockReturnValue(pending.promise);
    await openSession();
    await waitFor(() => expect(picker().textContent).toBe("Loading models"));
    picker().focus();
    await user.keyboard("{Enter}");
    const dialog = await openPicker(user);
    expect(dialog.getByText("Loading models…")).toBeTruthy();
    expect(modelRows()).toEqual([]);
    await act(async () => pending.resolve(failure("The agent could not list its models.")));
    expect(await dialog.findByText("The agent could not list its models.")).toBeTruthy();
    expect(picker().textContent).toBe("large");
    source.listModels.mockClear().mockResolvedValue(ok(sampleModels));
    screen.getByRole("searchbox", { name: "Search models" }).focus();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Try again" }));
    await user.keyboard("{Enter}");
    await listed();
    expect(source.listModels).toHaveBeenCalledTimes(1);
    expect(dialog.queryByText("The agent could not list its models.")).toBeNull();
    expect(chosen()).toEqual(["Large model Default"]);
  });

  test.each(["codex", "claudecode"])(
    "only Claude Code can change speed during a session with %s",
    async (agent) => {
      const { user, source } = startApp({
        sessions: [session("a", { agent, model: "large", state: "working", fast: true })],
        agents: [agentWith(agent, allCapabilities)],
        models: { [agent]: [{ ...sampleModels[1]!, fast: true }, large({ fast: true })] },
      });
      await openSession();
      await listed();
      await user.click(effortButton()!);
      const speed = screen.queryByRole("button", { name: "Fast mode" });
      if (agent === "claudecode") {
        await user.click(speed!);
        expect(source.setModel).toHaveBeenCalledExactlyOnceWith(
          "a",
          "large",
          null,
          undefined,
          false,
        );
      } else {
        expect(speed).toBeNull();
        await user.click(screen.getByRole("button", { name: "Medium" }));
        expect(source.setModel).toHaveBeenCalledExactlyOnceWith("a", "large", "medium");
        await chooseModel(user, "Large two");
        expect(source.setModel).toHaveBeenLastCalledWith("a", "large-2", null);
      }
    },
  );

  test("Enter after an arrow keeps the effort on the newly focused row", async () => {
    const row = session("a", { model: "large", thinkingLevel: "low", state: "working" });
    const { user, source } = startApp({ sessions: [row] });
    source.setModel.mockImplementation(async (_id, model, thinkingLevel) => {
      source.put({ sessions: [{ ...row, model, thinkingLevel }] });
      return done();
    });
    await openSession();
    await listed();
    effortButton()!.focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Low" })),
    );
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Medium" }));
    await user.keyboard("{Enter}");
    expect(effort()).toBe("Medium");
    expect(source.setModel).toHaveBeenCalledExactlyOnceWith("a", "large", "medium");
    await closePicker(user);
  });

  test("the picker hides model, effort and permission labels in order and reserves room for Full access when typing", async () => {
    const row = session("a", {
      model: "large",
      thinkingLevel: "high",
      mode: "ask",
      state: "working",
    });
    const { user, source } = startApp({ sessions: [row] });
    await openSession();
    await listed();
    const group = picker().parentElement!;
    expect(group.classList).toContain("@container/pickers");
    expect(within(picker()).getByText("Large model").classList).toContain(
      "@max-[19rem]/pickers:hidden",
    );
    expect(within(effortButton()!).getByText("High").classList).toContain(
      "@max-[16rem]/pickers:hidden",
    );
    expect(within(group).getByText("Ask for everything").classList).toContain(
      "@max-[13.5rem]/pickers:hidden",
    );
    act(() => source.put({ sessions: [{ ...row, mode: "full-access" }] }));
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Keep going");
    const full = within(group).getByText("Full access");
    expect(full.className).not.toContain("hidden");
    const actions = screen.getByRole("button", { name: "Send options" }).parentElement!;
    expect(within(actions).getByRole("button", { name: "Stop" })).toBeTruthy();
    expect(actions.classList).toContain("flex-wrap");
    expect(group.parentElement!.classList).toContain("min-w-36");
    const bar = screen.getByRole("button", { name: "Add to the message" }).parentElement!;
    expect(bar.contains(actions)).toBe(true);
    expect(bar.classList).toContain("@max-[21rem]:[--icon-button-size:1.5rem]");
    expect(actions.classList).toContain("@max-[21rem]:gap-0");
    for (const trigger of within(group).getAllByRole("button"))
      expect(trigger.classList).toContain("@max-[10.5rem]/pickers:px-1");
  });

  test("step through the levels and switch models, keeping the level only where the new model offers it", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large" })],
      models: { "sample-ready": [...sampleModels, large()] },
    });
    source.setModel.mockImplementation(async (_session, model, thinkingLevel) => {
      source.put({ sessions: [session("a", { state: "done", model, thinkingLevel })] });
      return done();
    });
    await openSession();
    await listed();
    await openPicker(user);
    const steps = [];
    for (let step = 0; step < 4; step++) {
      effortButton()!.focus();
      await user.keyboard("{ArrowRight}");
      steps.push(effort());
    }
    expect(steps).toEqual(["Low", "Medium", "High", "High"]);
    expect(source.setModel.mock.calls).toEqual([
      ["a", "large", "low"],
      ["a", "large", "medium"],
      ["a", "large", "high"],
    ]);

    await chooseModel(user, "Large two");
    expect(source.setModel).toHaveBeenLastCalledWith("a", "large-2", "high");
    await chooseModel(user, "Large model Default");
    expect(source.setModel).toHaveBeenLastCalledWith("a", "large", "high");
    await openPicker(user);
    effortButton()!.focus();
    await user.keyboard("{ArrowLeft}");
    expect(source.setModel).toHaveBeenLastCalledWith("a", "large", "medium");
    await chooseModel(user, "Large two");
    expect(source.setModel).toHaveBeenLastCalledWith("a", "large-2", null);
    await chooseModel(user, "Small model");
    expect(source.setModel).toHaveBeenLastCalledWith("a", "small", null);

    const calls = source.setModel.mock.calls.length;
    await chooseModel(user, "Small model");
    await openPicker(user);
    await user.click(agentButton("sample-ready"));
    expect(source.setModel).toHaveBeenCalledTimes(calls);
    expect(source.switchAgent).not.toHaveBeenCalled();

    source.setModel.mockResolvedValueOnce(failure("The model large is not available to you."));
    await chooseModel(user, "Large model Default");
    expect(await screen.findByText("The model large is not available to you.")).toBeTruthy();
    expect(picker().textContent).toBe("Small model");
    expect(picker().disabled).toBe(false);
    await openPicker(user);
    expect(chosen()).toEqual(["Small model"]);
  });

  test("close on a model chosen by keyboard, are disabled while the switch runs, show what the source reports after, and get focus back", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large", mode: "ask" })],
    });
    const pending = deferred<ReturnType<typeof done>>();
    source.setModel.mockReturnValue(pending.promise);
    await openSession();
    await listed();
    await openPicker(user);
    screen.getByRole("button", { name: "Small model" }).focus();
    await user.keyboard("{Enter}");
    expect(picker().disabled).toBe(true);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(picker().textContent).toBe("Large model");
    await user.click(picker());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(source.setModel).toHaveBeenCalledExactlyOnceWith("a", "small", null);
    act(() =>
      source.put({ sessions: [session("a", { state: "done", model: "small", mode: "ask" })] }),
    );
    // A browser takes focus from a control that becomes disabled. jsdom does not.
    act(() => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement).toBe(document.body);
    await act(async () => pending.resolve(done()));
    expect(picker().textContent).toBe("Small model");
    expect(picker().disabled).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(picker()));
  });
});

describe("the model and thinking pickers of the New session view", () => {
  const two = [
    agentWith("one", allCapabilities),
    agentWith("two", { ...allCapabilities }),
    agentWith("plain", {}),
  ];
  const models = {
    one: sampleModels,
    two: [large({ id: "other", name: "Other" })],
    plain: [],
  };

  async function newSession() {
    const app = startApp({ sessions: [], agents: two, models });
    const starts = vi.spyOn(app.source, "startSession").mockResolvedValue({
      outcome: "started",
      session: "started",
    });
    await waitFor(() => expect(pickerName()).toBe("Agent and model, one Large model"));
    const send = async () => {
      await app.user.type(screen.getByRole("textbox", { name: "Message" }), "Go{Enter}");
      return starts.mock.lastCall![0];
    };
    return { ...app, send };
  }

  async function setHigh(user: ReturnType<typeof startApp>["user"]) {
    await closePicker(user);
    effortButton()!.focus();
    await user.keyboard("{End}");
    expect(effort()).toBe("High");
  }

  test("start on the default model, put the level back each time the model changes, and send the choice", async () => {
    const { user, send } = await newSession();
    await openPicker(user);
    expect(chosen()).toEqual(["Large model Default"]);
    expect(effort()).toBe("Not set");
    await setHigh(user);
    await chooseModel(user, "Small model");
    await openPicker(user);
    expect(effortButton()).toBeNull();
    await chooseModel(user, "Large model Default");
    await openPicker(user);
    expect(effort()).toBe("Not set");
    await setHigh(user);
    expect(picker().textContent).toBe("Large model");
    expect(await send()).toMatchObject({ agent: "one", model: "large", thinkingLevel: "high" });
  });
});

type User = ReturnType<typeof startApp>["user"];

const meter = (name: string | RegExp = /^Context: /) => screen.queryByRole("button", { name });
const share = () => meter()!.querySelector<HTMLElement>("[data-share]")!.style.width;
const withContext = (used: number, limit = 100) => ({ context: { used, limit } });
const popoverOpen = () => screen.queryByRole("dialog", { name: "Context" });
const compactTitle = "Compact the conversation";

function start(
  fields: Partial<Parameters<typeof session>[1]> = {},
  capabilities: Partial<typeof allCapabilities> = {},
) {
  if (fields.context) showSummaryRows("context");
  return startApp({
    sessions: [session("a", { state: "done", ...fields })],
    agents: [agentWith("sample-ready", { ...allCapabilities, ...capabilities })],
  });
}

async function openMeter(user: User) {
  await user.click(await screen.findByRole("button", { name: /^Context: / }));
  return screen.findByRole("dialog", { name: "Context" });
}

async function paletteTitles(user: User) {
  await user.keyboard("{Control>}k{/Control}");
  const dialog = await screen.findByRole("dialog", { name: "Command palette" });
  await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole("combobox")));
  const titles = within(dialog)
    .getAllByRole("option")
    .map((option) => option.textContent);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  return titles;
}

describe("the context meter", () => {
  test("names and draws the share used as the source reports it, and opens to the figures", async () => {
    const { user, source } = start(withContext(424, 1000));
    await openSession();
    await screen.findByRole("button", { name: "Context: 42% used" });

    const report = (used: number, limit = 100) =>
      act(() =>
        source.put({ sessions: [session("a", { state: "done", ...withContext(used, limit) })] }),
      );
    report(746, 1000);
    expect(meter("Context: 75% used")).not.toBeNull();
    report(75);
    expect(share()).toBe("75%");
    report(208_000, 200_000);
    expect(meter("Context: 104% used")).not.toBeNull();
    expect(share()).toBe("100%");

    const popover = await openMeter(user);
    expect(within(popover).getByText("104% of the context used")).toBeTruthy();
    expect(within(popover).getByText("208,000 of 200,000 tokens")).toBeTruthy();
    expect(
      within(popover).getByText("Compacting summarises the conversation to free context."),
    ).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(popoverOpen()).toBeNull());
  });
});

describe("the figures of the ring", () => {
  test("a missing figure, or a limit of nothing, has no percentage and an empty ring", () => {
    expect(contextPercent(null)).toBeNull();
    expect(contextPercent({ used: 5, limit: 0 })).toBeNull();
    expect(ringShare(null)).toBe(0);
    expect(ringShare({ used: 5, limit: 0 })).toBe(0);
  });

  test("the levels change at 75 and 90, of the share itself and not of the rounded figure", () => {
    const levels = [74, 74.6, 75, 89, 89.6, 90].map((used) => contextLevel({ used, limit: 100 }));
    expect(levels).toEqual(["normal", "normal", "warning", "warning", "warning", "danger"]);
  });
});

describe("compacting", () => {
  const compactButton = (popover: HTMLElement) =>
    within(popover).getByRole<HTMLButtonElement>("button", { name: "Compact" });

  test("Compact in the popover is enabled only while the session can compact, and neither it nor the palette offers it once the agent cannot", async () => {
    const { user, source } = start(withContext(10));
    await openSession();
    const popover = await openMeter(user);
    const put = (fields: Parameters<typeof session>[1]) =>
      act(() => source.put({ sessions: [session("a", { ...withContext(10), ...fields })] }));

    expect(compactButton(popover).disabled).toBe(false);
    put({ state: "working" });
    expect(compactButton(popover).disabled).toBe(true);
    await user.click(compactButton(popover));
    act(() => source.put({ sessions: [needing("a", "approval", T0, withContext(10))] }));
    expect(compactButton(popover).disabled).toBe(true);
    put({ state: "error" });
    expect(compactButton(popover).disabled).toBe(false);
    expect(source.compact).not.toHaveBeenCalled();

    source.listAgents.mockResolvedValueOnce(
      ok([agentWith("sample-ready", { ...allCapabilities, compact: false })]),
    );
    await act(async () => listAgents(source));
    expect(within(popover).queryByRole("button", { name: "Compact" })).toBeNull();
    expect(within(popover).queryByText(/summarises/)).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(popoverOpen()).toBeNull());
    expect(await paletteTitles(user)).not.toContain(compactTitle);
  });

  test("Compact shows a failure in the popover until it closes, and is busy until one has started", async () => {
    const { user, source } = start(withContext(10));
    source.compact.mockResolvedValueOnce(failure("The agent cannot compact now."));
    await openSession();
    const popover = await openMeter(user);
    await user.click(compactButton(popover));
    expect(await within(popover).findByText("The agent cannot compact now.")).toBeTruthy();
    expect(popoverOpen()).not.toBeNull();
    expect(compactButton(popover).disabled).toBe(false);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(popoverOpen()).toBeNull());
    expect(screen.queryByText("The agent cannot compact now.")).toBeNull();
    const again = await openMeter(user);
    expect(within(again).queryByText("The agent cannot compact now.")).toBeNull();

    const pending = deferred<ReturnType<typeof done>>();
    source.compact.mockReturnValueOnce(pending.promise);
    const button = compactButton(again);
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(source.compact).toHaveBeenCalledTimes(2);
    expect(source.compact).toHaveBeenLastCalledWith("a");
    expect(button.disabled).toBe(true);
    expect(popoverOpen()).not.toBeNull();
    await act(async () => pending.resolve(done()));
    await waitFor(() => expect(popoverOpen()).toBeNull());
  });
});

describe("switching agent", () => {
  const first = { ...agentWith("quill", allCapabilities), name: "Quill" };
  const second = {
    ...agentWith("opal", allCapabilities),
    name: "Opal",
    modes: first.modes!.filter((m) => m.mode !== "auto"),
  };
  const row = (fields: Parameters<typeof session>[1] = {}) =>
    session("a", { agent: first.id, mode: "auto", ...fields });
  const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
  const command = commandById("session.switchAgent");
  const start = (agents: Agent[] = [first, second]) =>
    startApp({ sessions: [row(), session("b")], agents });
  type User = ReturnType<typeof start>["user"];
  async function choose(user: User) {
    await chooseAgent(user, "Opal");
    const dialog = await screen.findByRole("dialog", { name: "Switch to Opal?" });
    await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
    return dialog;
  }
  const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  const agentButtons = async (user: User) => {
    const rail = (await openPicker(user)).getByRole("button", { name: "Favorite models" });
    return [...rail.parentElement!.querySelectorAll("button")].slice(1);
  };

  test("lists arbitrary agents by name, leaves out one not installed, says why one cannot run, and marks hidden text and clips a name before a switch", async () => {
    const long = "a".repeat(79);
    const { user, source } = start([
      { ...second, name: long + "🐋\u202ex" },
      first,
      { ...agentWith("off", {}), name: "Missing", state: "missing", message: "Install it" },
      { ...agentWith("other", {}), name: "Other", state: "unknown", message: null },
    ]);
    source.listAgents.mockClear();
    await openSession();

    expect(source.listAgents).toHaveBeenCalledOnce();
    expect(pickerName()).toContain("Quill");
    const buttons = await agentButtons(user);
    expect(buttons.map((button) => [button.ariaLabel, button.disabled, button.title])).toEqual([
      [long + "🐋\u202ex", false, long + "🐋\u202ex"],
      ["Other", false, "Other"],
      ["Quill", false, "Quill"],
    ]);
    expect(buttons[1]!.querySelector('[aria-label="Unknown"]')).toBeTruthy();
    await user.click(agentButton("Quill"));
    expect(screen.queryByRole("dialog", { name: /^Switch to/ })).toBeNull();
    await user.click(buttons[0]!);
    await screen.findByRole("dialog", { name: `Switch to ${long}…?` });
    expect(source.switchAgent).not.toHaveBeenCalled();
  });

  async function blockedReason(user: User) {
    await openPicker(user);
    const other = agentButton("Opal");
    return other.disabled ? other.title : null;
  }

  test("the picker and command follow directory restrictions even if the queue read fails", async () => {
    const { user, source } = start();
    expect(command.available()).toBe(false);
    source.queue.mockResolvedValue(failed("Queue unavailable"));
    await openSession();
    const hold = { reason: "building", until: Date.now() + 60000 };
    const queue = { count: 1, version: 4 };
    for (const [entry, message] of [
      [
        needing("a", "approval", T0, { agent: first.id, hold, queue }),
        "Answer the open request before switching",
      ],
      [
        row({ state: "working", hold, queue }),
        "An agent holds this session working. Stop it before switching",
      ],
      [
        row({ worktree: { state: "missing", branch: "main" } }),
        "Whaleshark can’t find this session’s worktree. Check its folder or start a new session.",
      ],
    ] as const) {
      await act(async () => source.put({ sessions: [entry] }));
      expect(await blockedReason(user)).toBe(message);
      expect(agentButton("Quill").disabled).toBe(false);
      expect(command.available()).toBe(false);
    }
    expect(source.queue).toHaveBeenCalledWith("a");
    act(() =>
      source.put({
        sessions: [row({ archivedAt: T0, worktree: { state: "ready", branch: "main" } })],
      }),
    );
    expect(command.available()).toBe(true);
    expect(await blockedReason(user)).toBeNull();
  });

  test("the palette offers Switch agent while it is available, opens the list for keyboard selection, and Cancel returns focus without a call", async () => {
    const { user, source } = start();
    await openSession();
    await user.keyboard("{Control>}k{/Control}");
    const open = await screen.findByRole("dialog", { name: "Command palette" });
    const option = () => within(open).queryByRole("option", { name: "Switch agent…" });
    expect(option()).toBeTruthy();
    act(() => source.put({ sessions: [row({ state: "working" })] }));
    expect(option()).toBeNull();
    act(() => source.put({ sessions: [row()] }));
    await user.click(await within(open).findByRole("option", { name: "Switch agent…" }));
    const list = await screen.findByRole("dialog", { name: "Agent and model" });
    await waitFor(() => expect(list.contains(document.activeElement)).toBe(true));
    await user.tab();
    expect(document.activeElement).toBe(agentButton("Opal"));
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "Switch to Opal?" });
    await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
    expect(dialog.textContent).toContain(
      "The next message will carry a written record of the conversation to Opal. The old conversation with Quill will not resume. The model and thinking level reset to Opal's defaults.",
    );
    expect(dialog.textContent).toContain("The expected mode is Accept edits.");
    await user.click(button("Cancel"));
    await closed();
    await waitFor(() => expect(document.activeElement).toBe(picker()));
    expect(source.switchAgent).not.toHaveBeenCalled();
  });

  test("submits once, blocks dismissal while pending, and shows a server refusal during a concurrent turn", async () => {
    const { source, user } = start();
    const pending = deferred<Outcome<void>>();
    source.switchAgent.mockReturnValue(pending.promise);
    await openSession();
    await choose(user);
    const submit = button("Switch");
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(submit.getAttribute("aria-busy")).toBe("true");
    expect(submit.disabled && button("Cancel").disabled).toBe(true);
    expect(command.available()).toBe(false);
    await user.keyboard("{Escape}");
    act(() => source.put({ sessions: [row({ state: "working" })] }));
    const message = "Busy\u202e" + "a".repeat(300);
    await act(async () => pending.resolve(failed(message, "session_busy")));
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe(message.slice(0, 300) + "…");
    expect(alert.querySelector("[data-hidden-character]")).toBeTruthy();
    expect(submit.disabled).toBe(true);
    await user.click(button("Cancel"));
    await closed();
    expect(await blockedReason(user)).toContain("Wait for the agent");
    expect(source.switchAgent).toHaveBeenCalledExactlyOnceWith("a", "opal");
  });

  function withStartingModel(startWith: string) {
    const source = createMockSource(
      {
        projects: [project("p1")],
        sessions: [row({ model: "large", thinkingLevel: "high" })],
        settings: { ...sampleSettings, agentPreferences: { opal: { startWith } } },
      },
      { agents: [first, second], models: { quill: sampleModels, opal: sampleModels } },
    );
    return { ...renderApp({ source }), source };
  }

  test("turning an agent off only on the computer keeps Send and model controls in its session", async () => {
    const { user, source } = withStartingModel("small");
    await openSession();
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Continue");
    await act(async () => {
      await source.updateSettings({ agentPreferences: { quill: { off: true } } });
    });
    expect(button("Send").getAttribute("aria-disabled")).not.toBe("true");
    expect(screen.queryByRole("button", { name: "Choose folder agents" })).toBeNull();
    expect(pickerName()).toContain("Quill Large model High");
    await openPicker(user);
    expect(agentButton("Quill")).toBeTruthy();
    expect(agentButton("Opal")).toBeTruthy();
    await chooseModel(user, "Small model");
    await waitFor(() => expect(pickerName()).toContain("Quill Small model"));
  });

  test("turning off a session agent leaves its draft and offers only the other agent", async () => {
    const { user, source } = withStartingModel("small");
    await openSession();
    const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    await user.type(field, "Keep me");
    await act(async () => {
      await source.setProjectChoices("p1", { agentOverride: { agent: first.id, enabled: false } });
    });
    expect(field.value).toBe("Keep me");
    expect(source.getState()?.sessions[0]?.agent).toBe(first.id);
    expect(button("Send").getAttribute("aria-disabled")).toBe("true");
    expect(button("Choose folder agents")).toBeTruthy();
    await user.click(button("Switch agent"));
    await screen.findByRole("button", { name: "Opal" });
    expect(screen.queryByRole("button", { name: "Quill" })).toBeNull();
    await user.click(agentButton("Opal"));
    await user.click(await screen.findByRole("button", { name: "Switch" }));
    await closed();
    expect(field.value).toBe("Keep me");
    expect(source.getState()?.sessions[0]?.agent).toBe(second.id);
  });

  test("switches to the saved starting model and resets the thinking level", async () => {
    const { user, source } = withStartingModel("small");
    await openSession();
    await choose(user);
    await user.click(button("Switch"));
    await closed();
    expect(source.getState()?.sessions[0]).toMatchObject({
      agent: "opal",
      model: "small",
      thinkingLevel: null,
    });
    expect(pickerName()).toContain("Opal Small model");
  });

  test("keeps the switch and reports a refused starting model separately", async () => {
    const { user, source } = withStartingModel("retired");
    await openSession();
    await choose(user);
    await user.click(button("Switch"));
    await closed();
    expect(source.getState()?.sessions[0]).toMatchObject({ agent: "opal", model: null });
    expect(screen.getByRole("alert").textContent).toContain("The agent switched");
    expect(screen.getByRole("alert").textContent).toContain("retired");
    await chooseModel(user, "Small model");
    expect(source.getState()?.sessions[0]).toMatchObject({ agent: "opal", model: "small" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("shows a model refusal when the directory catches up with the switch", async () => {
    const { user, source } = withStartingModel("retired");
    vi.spyOn(source, "switchAgent").mockResolvedValueOnce(done());
    vi.spyOn(source, "setModel").mockResolvedValueOnce(failure("Model unavailable"));
    await openSession();
    await choose(user);
    await user.click(button("Switch"));
    await closed();
    expect(screen.queryByRole("alert")).toBeNull();
    act(() => source.put({ sessions: [row({ agent: second.id })] }));
    expect(screen.getByRole("alert").textContent).toContain("Model unavailable");
    act(() => source.put({ sessions: [row()] }));
    act(() => source.put({ sessions: [row({ agent: second.id })] }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("changes only through the directory and follows the new capabilities, modes, models and context", async () => {
    showSummaryRows("context");
    const { user, source } = startApp({
      sessions: [row({ model: "large", thinkingLevel: "high", context: { used: 50, limit: 100 } })],
      agents: [first, second],
      models: { quill: sampleModels, opal: [{ ...sampleModels[1]!, name: "Pearl" }] },
    });
    await openSession();
    expect(button("Context: 50% used")).toBeTruthy();
    const text = screen.getByLabelText<HTMLTextAreaElement>("Message");
    await user.click(text);
    await user.paste("keep me");
    await choose(user);
    act(() => source.put({ sessions: [row({ model: "small" })] }));
    await user.click(button("Switch"));
    await closed();
    expect(source.switchAgent).toHaveBeenCalledExactlyOnceWith("a", "opal");
    expect(source.send).not.toHaveBeenCalled();
    expect(text.value).toBe("keep me");
    expect(pickerName()).toBe("Agent and model, Opal Pearl");
    await openPicker(user);
    expect(shownMode()).toBe("Accept edits");
    expect(modelRows()).toEqual([{ text: "Pearl Default", chosen: true, disabled: false }]);
    expect(effort()).toBe("Not set");
    await closePicker(user);
    expect(meter()).toBeNull();
    expect(await screen.findByRole("button", { name: "Show handover for Opal" })).toBeTruthy();
  });
});
