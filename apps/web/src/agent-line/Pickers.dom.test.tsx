import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import type { Model } from "../sessions/data";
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
  modelRows,
  openPicker,
  picker,
  pickerName,
} from "../test/composer-picker";
import { needing, session } from "../test/sessions";
import { ok } from "../sessions/project-actions";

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
  test("are absent for an agent that offers no models, which is not asked for any", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large" })],
      agents: [agentWith("sample-ready", { ...allCapabilities, models: false })],
    });
    await openSession();
    await screen.findByRole("textbox", { name: "Message" });
    await act(async () => {});
    await openPicker(user);
    expect(modelRows()).toEqual([]);
    expect(screen.getByText("This agent uses its default model.")).toBeTruthy();
    expect(effortSlider()).toBeNull();
    expect(source.listModels).not.toHaveBeenCalled();
  });

  test("ask for the models when shown and again on connect, keeping the model's name while the connection is away", async () => {
    const { source } = startApp({ sessions: [session("a", { state: "done", model: "large" })] });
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
  });

  test("list each model with the default one marked and chosen, and show the effort only for a model with levels", async () => {
    const { user, source } = startApp({ sessions: [session("a", { state: "done" })] });
    await openSession();
    await listed();
    expect(picker().textContent).toBe("Large model");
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

  test("show a model the list no longer holds by its id, and list the others", async () => {
    const { user } = startApp({ sessions: [session("a", { state: "done", model: "retired" })] });
    await openSession();
    await waitFor(() => expect(picker().textContent).toBe("retired"));
    await openPicker(user);
    await waitFor(() => expect(texts()).toEqual(["Small model", "Large model Default"]));
    expect(chosen()).toEqual([]);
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

  test("are disabled while a switch runs, and show what the source reports after", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large", mode: "ask" })],
    });
    const pending = deferred<ReturnType<typeof done>>();
    source.setModel.mockReturnValue(pending.promise);
    await openSession();
    await listed();
    await chooseModel(user, "Small model");
    expect(picker().disabled).toBe(true);
    expect(modelRows().map((row) => row.disabled)).toEqual([true, true]);
    expect(effortSlider()!.hasAttribute("disabled")).toBe(true);
    expect(picker().textContent).toBe("Large model");
    await user.click(screen.getByRole("button", { name: "Large model Default" }));
    effortSlider()!.focus();
    await user.keyboard("{ArrowRight}");
    expect(source.setModel).toHaveBeenCalledTimes(1);
    act(() =>
      source.put({ sessions: [session("a", { state: "done", model: "small", mode: "ask" })] }),
    );
    await act(async () => pending.resolve(done()));
    expect(picker().textContent).toBe("Small model");
    expect(picker().disabled).toBe(false);
    expect(effortSlider()).toBeNull();
  });

  test.each([
    ["the model", "stays open", () => screen.getByRole("button", { name: "Small model" })],
    ["the model", "closes", () => picker()],
  ] as const)(
    "take focus again after a switch of %s by keyboard when the picker %s",
    async (_control, after, focused) => {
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
      if (after === "closes") await closePicker(user);
      // A browser takes focus from a control that becomes disabled. jsdom does not.
      act(() => (document.activeElement as HTMLElement).blur());
      expect(document.activeElement).toBe(document.body);
      await act(async () => pending.resolve(done()));
      await waitFor(() => expect(document.activeElement).toBe(focused()));
    },
  );

  test("work while the agent works or needs the user", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "working", model: "large" })],
    });
    await openSession();
    await listed();
    await chooseModel(user, "Small model");
    expect(source.setModel).toHaveBeenLastCalledWith("a", "small", null);
    act(() => source.put({ sessions: [needing("a", "approval", undefined, { model: "large" })] }));
    await waitFor(() => expect(picker().disabled).toBe(false));
    await chooseModel(user, "Small model");
    expect(source.setModel).toHaveBeenCalledTimes(2);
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

  test("start on the default model, put the level back each time the model changes, and send the choice", async () => {
    const { user, send } = await newSession();
    await openPicker(user);
    expect(chosen()).toEqual(["Large model Default"]);
    expect(effort()).toBe("Not set");
    await setHigh(user);
    await chooseModel(user, "Small model");
    expect(effortSlider()).toBeNull();
    await chooseModel(user, "Large model Default");
    expect(effort()).toBe("Not set");
    await setHigh(user);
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

  test("keep the choice and the model's name while the list loads again, and send it", async () => {
    const { user, source, send } = await newSession();
    await setHigh(user);
    const reloading = deferred<ReturnType<typeof ok<readonly Model[]>>>();
    source.listModels.mockReturnValue(reloading.promise);
    act(() => source.reconnect());
    await waitFor(() => expect(source.listModels).toHaveBeenCalledTimes(2));
    expect(picker().textContent).toBe("Large modelHigh");
    expect(await send()).toMatchObject({ model: "large", thinkingLevel: "high" });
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
