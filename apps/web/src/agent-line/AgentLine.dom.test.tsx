import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { commandById } from "../commands/registry";
import type { Agent, Model } from "../sessions/data";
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
  effortSlider,
  modeButton,
  modelRows,
  openPicker,
  picker,
  pickerName,
} from "../test/composer-picker";
import { needing, session, T0 } from "../test/sessions";
import { appFailures, failed, ok, type Outcome } from "../sessions/project-actions";
import { listAgents } from "../new-session/agents";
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
  test("are absent for an agent that offers no models, which is not asked for any, and so is the context meter when it offers no context figure", async () => {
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
    expect(effortSlider()).toBeNull();
    expect(source.listModels).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^Context: / })).toBeNull();
  });

  test("list each model with the default one marked and chosen, ask again on connect, show the effort only for a model with levels, and switch while the agent works or needs the user", async () => {
    const { user, source } = startApp({ sessions: [session("a", { state: "done" })] });
    await openSession();
    await listed();
    expect(source.listModels).toHaveBeenCalledExactlyOnceWith("sample-ready");
    act(() => source.disconnect());
    await act(async () => {});
    expect(picker().textContent).toBe("Large model");
    expect(source.listModels).toHaveBeenCalledOnce();
    act(() => source.reconnect());
    expect(picker().textContent).toBe("Large model");
    await waitFor(() => expect(source.listModels).toHaveBeenCalledTimes(2));

    await openPicker(user);
    expect(texts()).toEqual(["Small model", "Large model Default"]);
    expect(chosen()).toEqual(["Large model Default"]);
    expect(effort()).toBe("Not set");
    act(() => source.put({ sessions: [session("a", { state: "done", model: "small" })] }));
    expect(effortSlider()).toBeNull();
    act(() => source.put({ sessions: [session("a", { state: "done", model: "large" })] }));
    expect(effort()).toBe("Not set");
    act(() =>
      source.put({
        sessions: [session("a", { state: "done", model: "large", thinkingLevel: "high" })],
      }),
    );
    expect(effort()).toBe("High");
    expect(picker().textContent).toBe("Large modelHigh");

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

  test("list the agent's default first when the list marks no model as the default", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large" })],
      models: { "sample-ready": sampleModels.map((model) => ({ ...model, isDefault: false })) },
    });
    await openSession();
    await listed();
    await openPicker(user);
    expect(texts()).toEqual(["Agent's default", "Small model", "Large model"]);
    expect(chosen()).toEqual(["Large model"]);
    await chooseModel(user, "Agent's default");
    expect(source.setModel).toHaveBeenCalledExactlyOnceWith("a", null, null);
    act(() => source.put({ sessions: [session("a", { state: "done" })] }));
    expect(chosen()).toEqual(["Agent's default"]);
  });

  test("show the current model's id while the list loads or fails, with Try again reached from the keyboard", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large" })],
    });
    const pending = deferred<ReturnType<typeof failure>>();
    source.listModels.mockReturnValueOnce(pending.promise);
    await openSession();
    await waitFor(() => expect(picker().textContent).toBe("large"));
    picker().focus();
    await user.keyboard("{Enter}");
    const dialog = await openPicker(user);
    expect(dialog.getByText("Loading models…")).toBeTruthy();
    expect(modelRows()).toEqual([]);
    await act(async () => pending.resolve(failure("The agent could not list its models.")));
    expect(await dialog.findByText("The agent could not list its models.")).toBeTruthy();
    expect(picker().textContent).toBe("large");
    screen.getByRole("searchbox", { name: "Search models" }).focus();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Try again" }));
    await user.keyboard("{Enter}");
    await listed();
    expect(source.listModels).toHaveBeenCalledTimes(2);
    expect(dialog.queryByText("The agent could not list its models.")).toBeNull();
    expect(chosen()).toEqual(["Large model Default"]);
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
      effortSlider()!.focus();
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
    effortSlider()!.focus();
    await user.keyboard("{ArrowLeft}");
    expect(source.setModel).toHaveBeenLastCalledWith("a", "large", "medium");
    await chooseModel(user, "Large two");
    expect(source.setModel).toHaveBeenLastCalledWith("a", "large-2", null);
    await chooseModel(user, "Small model");
    expect(source.setModel).toHaveBeenLastCalledWith("a", "small", null);

    const calls = source.setModel.mock.calls.length;
    await chooseModel(user, "Small model");
    await user.click(agentButton("sample-ready"));
    expect(source.setModel).toHaveBeenCalledTimes(calls);
    expect(source.switchAgent).not.toHaveBeenCalled();

    source.setModel.mockResolvedValueOnce(failure("The model large is not available to you."));
    await chooseModel(user, "Large model Default");
    expect(await screen.findByText("The model large is not available to you.")).toBeTruthy();
    expect(picker().textContent).toBe("Small model");
    expect(chosen()).toEqual(["Small model"]);
    expect(picker().disabled).toBe(false);
  });

  test("are disabled while a switch runs, show what the source reports after, and give focus back to the model chosen by keyboard", async () => {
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
    expect(modelRows().map((row) => row.disabled)).toEqual([true, true]);
    expect(effortSlider()!.hasAttribute("disabled")).toBe(true);
    expect(picker().textContent).toBe("Large model");
    await user.click(screen.getByRole("button", { name: "Large model Default" }));
    effortSlider()!.focus();
    await user.keyboard("{ArrowRight}");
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
    expect(effortSlider()).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Small model" })),
    );
  });

  test("take focus again after a switch of the model by keyboard when the picker closes", async () => {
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
    expect(source.setModel).toHaveBeenCalledOnce();
    await closePicker(user);
    // A browser takes focus from a control that becomes disabled. jsdom does not.
    act(() => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement).toBe(document.body);
    await act(async () => pending.resolve(done()));
    await waitFor(() => expect(document.activeElement).toBe(picker()));
  });

  test("draw a model's name as text with hidden characters made visible, cut to a limit", async () => {
    const { user } = startApp({
      sessions: [session("a", { state: "done" })],
      models: {
        "sample-ready": [
          {
            id: "odd",
            name: `Odd\u202emodel ${"n".repeat(200)}`,
            description: null,
            isDefault: false,
            levels: [],
          },
        ],
      },
    });
    await openSession();
    const dialog = await openPicker(user);
    const row = await dialog.findByRole("button", { name: /^Odd/ });
    expect(row.querySelectorAll("[data-hidden-character='U+202E']")).toHaveLength(1);
    expect(row.textContent.length).toBeLessThan(100);
    expect(row.textContent).toContain("…");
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
      await closePicker(app.user);
      await app.user.type(screen.getByRole("textbox", { name: "Message" }), "Go{Enter}");
      return starts.mock.lastCall![0];
    };
    return { ...app, send };
  }

  async function setHigh(user: ReturnType<typeof startApp>["user"]) {
    await openPicker(user);
    effortSlider()!.focus();
    await user.keyboard("{End}");
    expect(effort()).toBe("High");
  }

  test("start on the default model, put the level back each time the model changes, and send the choice kept while the list loads again", async () => {
    const { user, source, send } = await newSession();
    await openPicker(user);
    expect(chosen()).toEqual(["Large model Default"]);
    expect(effort()).toBe("Not set");
    await setHigh(user);
    await chooseModel(user, "Small model");
    expect(effortSlider()).toBeNull();
    await chooseModel(user, "Large model Default");
    expect(effort()).toBe("Not set");
    await setHigh(user);
    const reloading = deferred<ReturnType<typeof ok<readonly Model[]>>>();
    source.listModels.mockReturnValue(reloading.promise);
    act(() => source.reconnect());
    await waitFor(() => expect(source.listModels).toHaveBeenCalledTimes(2));
    expect(picker().textContent).toBe("Large modelHigh");
    expect(await send()).toMatchObject({ agent: "one", model: "large", thinkingLevel: "high" });
  });

  test("put both back each time the agent changes, even to an agent chosen before", async () => {
    const { user, send } = await newSession();
    await setHigh(user);
    await chooseAgent(user, "two");
    await waitFor(() => expect(texts()).toEqual(["Agent's default", "Other"]));
    expect(chosen()).toEqual(["Agent's default"]);
    await chooseAgent(user, "one");
    await waitFor(() => expect(pickerName()).toBe("Agent and model, one Large model"));
    expect(effort()).toBe("Not set");
    expect(await send()).toMatchObject({ model: null, thinkingLevel: null });
  });

  test("ask for the models of the agent chosen, and drop a reply for the agent left or passed by a newer listing", async () => {
    const { user, source } = await newSession();
    expect(source.listModels).toHaveBeenCalledWith("one");
    const slow = deferred<ReturnType<typeof ok<readonly Model[]>>>();
    source.listModels.mockReturnValueOnce(slow.promise);
    await chooseAgent(user, "two");
    await waitFor(() => expect(source.listModels).toHaveBeenLastCalledWith("two"));
    await chooseAgent(user, "one");
    await listed();
    await act(async () =>
      slow.resolve(ok([large({ id: "stale", name: "Stale", isDefault: true })])),
    );
    expect(pickerName()).toBe("Agent and model, one Large model");
    expect(texts()).toEqual(["Small model", "Large model Default"]);

    const old = deferred<ReturnType<typeof ok<readonly Model[]>>>();
    source.listModels.mockReturnValueOnce(old.promise);
    const before = source.listModels.mock.calls.length;
    act(() => source.reconnect());
    await waitFor(() => expect(source.listModels.mock.calls.length).toBeGreaterThan(before + 1));
    await listed();
    await act(async () =>
      old.resolve(ok([large({ id: "stale", name: "Stale", isDefault: true })])),
    );
    await openPicker(user);
    expect(texts()).toEqual(["Small model", "Large model Default"]);
  });

  test("show the failure of the list with Try again, and are absent for an agent that offers no models", async () => {
    const app = startApp({ sessions: [], agents: two, models });
    const starts = vi.spyOn(app.source, "startSession").mockResolvedValue({
      outcome: "started",
      session: "started",
    });
    app.source.listModels.mockResolvedValueOnce(failure("Could not list."));
    await waitFor(() => expect(pickerName()).toContain("one"));
    const dialog = await openPicker(app.user);
    expect(await dialog.findByText("Could not list.")).toBeTruthy();
    await app.user.click(dialog.getByRole("button", { name: "Try again" }));
    await listed();

    await chooseAgent(app.user, "plain");
    expect(await screen.findByText("This agent uses its default model.")).toBeTruthy();
    expect(modelRows()).toEqual([]);
    expect(effortSlider()).toBeNull();
    expect(app.source.listModels).not.toHaveBeenCalledWith("plain");
    await closePicker(app.user);
    await app.user.type(screen.getByRole("textbox", { name: "Message" }), "Go{Enter}");
    expect(starts.mock.lastCall![0]).toMatchObject({
      agent: "plain",
      model: null,
      thinkingLevel: null,
    });
  });
});

type User = ReturnType<typeof startApp>["user"];

const meter = (name: string | RegExp = /^Context: /) => screen.queryByRole("button", { name });
const arc = () => meter()!.querySelector<SVGCircleElement>("[data-arc]");
const withContext = (used: number, limit = 100) => ({ context: { used, limit } });
const popoverOpen = () => screen.queryByRole("dialog", { name: "Context" });
const compactTitle = "Compact the conversation";

function start(
  fields: Partial<Parameters<typeof session>[1]> = {},
  capabilities: Partial<typeof allCapabilities> = {},
) {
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

async function openComposer() {
  await openSession();
  await screen.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(pickerName()).toContain("Large model"));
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
    expect(arc()!.getAttribute("class")).toBe("stroke-accent");
    report(75);
    expect(arc()!.getAttribute("class")).toBe("stroke-appr-badge-fg");
    expect(arc()!.getAttribute("stroke-dasharray")).toBe("75 100");
    report(95);
    expect(arc()!.getAttribute("class")).toBe("stroke-error");
    report(208_000, 200_000);
    expect(meter("Context: 104% used")).not.toBeNull();
    expect(arc()!.getAttribute("stroke-dasharray")).toBe("100 100");

    const popover = await openMeter(user);
    expect(within(popover).getByText("104% of the context used")).toBeTruthy();
    expect(within(popover).getByText("208,000 of 200,000 tokens")).toBeTruthy();
    expect(
      within(popover).getByText("Compacting summarises the conversation to free context."),
    ).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(popoverOpen()).toBeNull());
  });

  test("is named not known yet, with an empty ring, until the first reply", async () => {
    const { user } = start();
    await openSession();
    expect(await screen.findByRole("button", { name: "Context: not known yet" })).toBeTruthy();
    expect(arc()).toBeNull();
    const popover = await openMeter(user);
    expect(within(popover).getByText("Shown after the agent's first reply")).toBeTruthy();
    expect(within(popover).queryByText(/tokens$/)).toBeNull();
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
    put({ state: "idle" });
    expect(compactButton(popover).disabled).toBe(true);
    put({ state: "stopped" });
    expect(compactButton(popover).disabled).toBe(false);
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

  test("the palette offers the command only for an open session that can compact, and it compacts that session or shows why not", async () => {
    const { user, source } = start({ state: "done" });
    source.compact.mockResolvedValueOnce(failure("The agent cannot compact now."));
    expect(await paletteTitles(user)).not.toContain(compactTitle);
    await openComposer();
    expect(await paletteTitles(user)).toContain(compactTitle);
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    expect(await paletteTitles(user)).not.toContain(compactTitle);
    act(() => source.put({ sessions: [session("a", { state: "error" })] }));
    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    await user.click(await within(palette).findByRole("option", { name: compactTitle }));
    expect(await screen.findByText("The agent cannot compact now.")).toBeTruthy();
    expect(source.compact).toHaveBeenCalledExactlyOnceWith("a");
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

  test("keeps the session's agent shown while loading, on failure and after its removal", async () => {
    const { source, user } = start([first]);
    await openSession();
    expect(pickerName()).toContain("Quill");
    expect(await agentButtons(user)).toHaveLength(1);
    await closePicker(user);
    const load = deferred<Outcome<Agent[]>>();
    source.listAgents.mockReturnValueOnce(load.promise);
    act(() => listAgents(source));
    expect(pickerName()).toContain("Quill");
    expect(command.available()).toBe(false);
    await act(async () => load.resolve(failed("no list")));
    expect(pickerName()).toContain("Quill");
    expect((await openPicker(user)).getByText("no list")).toBeTruthy();
    expect(command.available()).toBe(false);
    source.listAgents.mockResolvedValueOnce(ok([second]));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(pickerName()).toBe("Agent and model, Quill");
    await choose(user);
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
        row({ state: "working", queue }),
        "Wait for the agent to finish, or stop it, before switching",
      ],
      [row({ queue }), "Send or remove the queued messages before switching"],
      [row({ worktree: { state: "missing", branch: "main" } }), "The worktree is missing."],
      [row({ worktree: { state: "removed", branch: "main" } }), "The worktree was removed."],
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
    const connection = source.getConnection();
    if (connection.source !== "server") throw Error();
    vi.spyOn(source, "getConnection").mockReturnValue({ ...connection, live: false });
    act(() => source.reconnect());
    expect(await blockedReason(user)).toBe("test machine is not connected.");
    expect(picker().disabled).toBe(true);
    expect(command.available()).toBe(false);
  });

  test("the palette offers Switch agent while it is available, opens the list for keyboard selection, and Escape and Cancel return focus without a call", async () => {
    const { user, source } = start();
    await openSession();
    await user.keyboard("{Control>}k{/Control}");
    const open = await screen.findByRole("dialog", { name: "Command palette" });
    const option = () => within(open).queryByRole("option", { name: "Switch agent…" });
    expect(option()).toBeTruthy();
    act(() => source.put({ sessions: [row({ state: "working" })] }));
    expect(option()).toBeNull();
    act(() => source.put({ sessions: [row()] }));
    expect(option()).toBeTruthy();
    const load = deferred<Outcome<Agent[]>>();
    source.listAgents.mockReturnValueOnce(load.promise);
    act(() => listAgents(source));
    expect(option()).toBeNull();
    await act(async () => load.resolve(ok([first, second])));
    expect(option()).toBeTruthy();
    await user.keyboard("{Escape}");
    await closed();
    for (const cancel of ["list", "escape", "cancel"]) {
      await user.keyboard("{Control>}k{/Control}");
      const palette = await screen.findByRole("dialog", { name: "Command palette" });
      await user.click(within(palette).getByRole("option", { name: "Switch agent…" }));
      const list = await screen.findByRole("dialog", { name: "Agent and model" });
      await waitFor(() => expect(list.contains(document.activeElement)).toBe(true));
      await user.tab();
      expect(document.activeElement).toBe(agentButton("Opal"));
      if (cancel !== "list") {
        await user.keyboard("{Enter}");
        const dialog = await screen.findByRole("dialog", { name: "Switch to Opal?" });
        await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
        expect(dialog.textContent).toContain(
          "The next message will carry a written record of the conversation to Opal. The old conversation with Quill will not resume. The model and thinking level reset to Opal's defaults.",
        );
        expect(dialog.textContent).toContain("The expected mode is Accept edits.");
      }
      if (cancel === "cancel") await user.click(button("Cancel"));
      else await user.keyboard("{Escape}");
      await closed();
      await waitFor(() => expect(document.activeElement).toBe(picker()));
    }
    expect(source.switchAgent).not.toHaveBeenCalled();
  });

  test("rechecks the latest state, submits once, blocks dismissal while pending, and shows a server refusal during a concurrent turn", async () => {
    const { source, user } = start();
    const pending = deferred<Outcome<void>>();
    source.switchAgent.mockReturnValue(pending.promise);
    await openSession();
    await choose(user);
    const submit = button("Switch");
    const state = source.getState()!;
    const connection = source.getConnection();
    if (connection.source !== "server") throw Error();
    const getState = vi.spyOn(source, "getState");
    getState.mockReturnValueOnce({ ...state, sessions: [row({ state: "working" })] });
    fireEvent.click(submit);
    getState.mockReturnValueOnce({ ...state, sessions: [row({ agent: second.id })] });
    fireEvent.click(submit);
    vi.spyOn(source, "getConnection").mockReturnValueOnce({ ...connection, live: false });
    fireEvent.click(submit);
    expect(source.switchAgent).not.toHaveBeenCalled();
    getState.mockRestore();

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

  test("changes only through the directory and follows the new capabilities, modes, models and context", async () => {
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
    expect(modeButton()!.title).toBe("Accept edits");
    expect(modelRows()).toEqual([{ text: "Pearl Default", chosen: true, disabled: false }]);
    expect(effortSlider()!.getAttribute("aria-valuetext")).toBe("Not set");
    await closePicker(user);
    expect(button("Context: not known yet")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Show handover for Opal" })).toBeTruthy();
  });

  test("tracks the actual parent, offered modes, readiness and holds while confirming", async () => {
    const { user, source } = start();
    await openSession();
    const put = (fields: Parameters<typeof session>[1]) =>
      act(() => source.put({ sessions: [row(fields)] }));
    act(() => source.put({ sessions: [row({ startedBy: "b" }), session("b", { mode: "ask" })] }));
    const dialog = await choose(user);
    expect(dialog.textContent).toContain("The expected mode is Accept edits.");
    put({ parent: "b" });
    expect(dialog.textContent).toContain("The expected mode is Ask for everything.");
    put({ parent: "b", hold: { reason: "waiting", until: Date.now() + 60000 } });
    expect(button("Switch").disabled).toBe(true);
    put({ mode: "ask" });
    expect(dialog.textContent).not.toContain("expected mode");
    async function offer(patch: Partial<Agent>) {
      source.listAgents.mockResolvedValueOnce(ok([first, { ...second, ...patch }]));
      await act(async () => listAgents(source));
    }
    await offer({ modes: [{ mode: "full-access", enforcedBy: "agent" }] });
    expect(dialog.textContent).toContain(
      "Opal offers no mode with this session's permissions or fewer. Change the session's mode first.",
    );
    expect(button("Switch").disabled).toBe(true);
    put({ mode: "future" });
    expect(button("Switch").disabled).toBe(false);
    expect(dialog.textContent).not.toContain("expected mode");
    await offer({ modes: [{ mode: "future" as never, enforcedBy: "agent" }] });
    put({});
    expect(button("Switch").disabled).toBe(false);
    expect(dialog.textContent).not.toContain("expected mode");
    await offer({ modes: null });
    expect(button("Switch").disabled).toBe(false);
    expect(dialog.textContent).not.toContain("expected mode");
    await offer({ state: "outdated", message: "Please update" });
    expect(button("Switch").disabled).toBe(true);
    expect(dialog.textContent).toContain("Please update");
    await offer({ name: "Renamed" });
    await closed();
    expect(source.switchAgent).not.toHaveBeenCalled();
  });

  test("reports a refusal or lost reply without retrying", async () => {
    const { source, user } = start();
    await openSession();
    const cases = [
      [
        failed<void>("Unknown", "unknown_method"),
        "The server on test machine cannot switch agents. Update the server.",
      ],
      [failed<void>("A subagent is running.", "session_busy"), "A subagent is running."],
      [failed<void>(appFailures.timeout), "may have switched"],
    ] as const;
    for (const [index, [result, message]] of cases.entries()) {
      source.switchAgent.mockResolvedValueOnce(result);
      const dialog = await choose(user);
      await user.click(button("Switch"));
      expect(within(dialog).getByRole("alert").textContent).toContain(message);
      await user.click(button("Cancel"));
      await closed();
      expect(source.switchAgent).toHaveBeenCalledTimes(index + 1);
      expect(pickerName()).toContain("Quill");
    }
  });

  test("the confirmation follows an archived grandparent's mode, blocks a higher minimum, and closes after an external switch but not a model change", async () => {
    const { user, source } = startApp({
      agents: [first, second],
      sessions: [
        row({ parent: "p" }),
        session("p", { mode: "auto", parent: "g" }),
        session("g", { mode: "ask", archivedAt: T0 }),
      ],
    });
    await openSession();
    const dialog = await choose(user);
    expect(dialog.textContent).toContain("The expected mode is Ask for everything.");
    act(() => source.put({ sessions: [session("g", { mode: "future" })] }));
    expect(dialog.textContent).not.toContain("expected mode");
    expect(button("Switch").disabled).toBe(false);
    act(() => source.put({ sessions: [session("g", { mode: "ask" })] }));
    source.listAgents.mockResolvedValueOnce(
      ok([first, { ...second, modes: second.modes.filter((m) => m.mode !== "ask") }]),
    );
    await act(async () => listAgents(source));
    expect(button("Switch").disabled).toBe(true);
    act(() => source.put({ sessions: [session("g", { mode: "accept-edits" })] }));
    expect(button("Switch").disabled).toBe(false);
    expect(dialog.textContent).toContain("The expected mode is Accept edits.");
    act(() =>
      source.put({ sessions: [row({ parent: "p", model: "changed", thinkingLevel: "high" })] }),
    );
    expect(button("Switch").disabled).toBe(false);
    act(() => source.put({ sessions: [row({ parent: "p", agent: "opal" })] }));
    await closed();
    expect(pickerName()).toContain("Opal");
    expect(source.switchAgent).not.toHaveBeenCalled();
  });

  test("the agents to switch to stay distinct when a name already contains another agent’s id suffix", async () => {
    const { user } = start([
      first,
      second,
      { ...second, id: "two" },
      { ...second, id: "three", name: "Opal (opal)" },
      { ...second, id: "four", name: "Opal (opal) (three)" },
    ]);
    await openSession();
    const titles = [];
    for (let at = 0; at < 4; at++) {
      await user.click((await agentButtons(user))[at]!);
      const dialog = await screen.findByRole("dialog", { name: /^Switch to/ });
      titles.push(within(dialog).getByRole("heading").textContent.slice("Switch to ".length, -1));
      await user.click(button("Cancel"));
      await closed();
    }
    expect(titles).toEqual([
      "Opal (opal)",
      "Opal (two)",
      "Opal (opal) (three)",
      "Opal (opal) (three) (four)",
    ]);
  });
});
