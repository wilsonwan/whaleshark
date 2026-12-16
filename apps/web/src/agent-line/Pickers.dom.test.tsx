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

  test("changes effort and model through the shared session composer", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large", mode: "ask" })],
    });
    await openSession();
    await user.click(await screen.findByRole("button", { name: /Agent and model, .*Large model/ }));
    const effort = await screen.findByRole("slider", { name: "Effort" });
    effort.focus();
    await user.keyboard("{End}");
    expect(source.setModel).toHaveBeenCalledWith("a", "large", "high");
    await user.click(screen.getByRole("button", { name: "Small model" }));
    expect(source.setModel).toHaveBeenCalledWith("a", "small", null);
  });

  test("ask for the agent's models when the session is shown, and again when the app connects", async () => {
    const { source } = startApp({ sessions: [session("a", { state: "done" })] });
    await openSession();
    await listed();
    expect(source.listModels).toHaveBeenCalledExactlyOnceWith("sample-ready");
    act(() => source.reconnect());
    await waitFor(() => expect(source.listModels).toHaveBeenCalledTimes(2));
  });

  test("keep the model's name while the connection is away, and do not ask for the list then", async () => {
    const { source } = startApp({ sessions: [session("a", { state: "done", model: "large" })] });
    await openSession();
    await listed();
    act(() => source.disconnect());
    await act(async () => {});
    expect(picker().textContent).toBe("Large model");
    expect(source.listModels).toHaveBeenCalledOnce();
    act(() => source.reconnect());
    expect(picker().textContent).toBe("Large model");
    await waitFor(() => expect(source.listModels).toHaveBeenCalledTimes(2));
  });

  test("list each model, with the default one marked and chosen", async () => {
    const { user } = startApp({ sessions: [session("a", { state: "done" })] });
    await openSession();
    await listed();
    expect(picker().textContent).toBe("Large model");
    await openPicker(user);
    expect(texts()).toEqual(["Small model", "Large model Default"]);
    expect(chosen()).toEqual(["Large model Default"]);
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

  test("show the current model's id while the list is on its way", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large" })],
    });
    const pending = deferred<ReturnType<typeof ok<readonly Model[]>>>();
    source.listModels.mockReturnValue(pending.promise);
    await openSession();
    await waitFor(() => expect(picker().textContent).toBe("large"));
    const dialog = await openPicker(user);
    expect(dialog.getByText("Loading models…")).toBeTruthy();
    expect(modelRows()).toEqual([]);
    await act(async () => pending.resolve(ok(sampleModels)));
    await listed();
    expect(chosen()).toEqual(["Large model Default"]);
  });

  test("show the list's failure with Try again, and the current model's id", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large" })],
    });
    source.listModels.mockResolvedValueOnce(failure("The agent could not list its models."));
    await openSession();
    await waitFor(() => expect(picker().textContent).toBe("large"));
    const dialog = await openPicker(user);
    expect(await dialog.findByText("The agent could not list its models.")).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(source.listModels).toHaveBeenCalledTimes(2));
    await listed();
    expect(dialog.queryByText("The agent could not list its models.")).toBeNull();
  });

  test("reach Try again from the keyboard", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large" })],
    });
    source.listModels.mockResolvedValueOnce(failure("Nope."));
    await openSession();
    await waitFor(() => expect(picker().textContent).toBe("large"));
    picker().focus();
    await user.keyboard("{Enter}");
    await screen.findByText("Nope.");
    screen.getByRole("searchbox", { name: "Search models" }).focus();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Try again" }));
    await user.keyboard("{Enter}");
    await listed();
  });

  test("show a model the list no longer holds by its id, and list the others", async () => {
    const { user } = startApp({ sessions: [session("a", { state: "done", model: "retired" })] });
    await openSession();
    await waitFor(() => expect(picker().textContent).toBe("retired"));
    await openPicker(user);
    await waitFor(() => expect(texts()).toEqual(["Small model", "Large model Default"]));
    expect(chosen()).toEqual([]);
  });

  test("show the effort only for a model with levels", async () => {
    const { user, source } = startApp({ sessions: [session("a", { state: "done" })] });
    await openSession();
    await listed();
    await openPicker(user);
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

  test("step through the model's levels in order", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large" })],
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
  });

  test("switch the model with the session's level kept when the new model offers it", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large", thinkingLevel: "high" })],
      models: { "sample-ready": [...sampleModels, large()] },
    });
    await openSession();
    await listed();
    await chooseModel(user, "Large two");
    expect(source.setModel).toHaveBeenCalledExactlyOnceWith("a", "large-2", "high");
  });

  test("switch the model with the level reset when the new model lacks it, or has none", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large", thinkingLevel: "medium" })],
      models: { "sample-ready": [...sampleModels, large()] },
    });
    await openSession();
    await listed();
    await chooseModel(user, "Large two");
    expect(source.setModel).toHaveBeenLastCalledWith("a", "large-2", null);
    await waitFor(() => expect(picker().disabled).toBe(false));
    await chooseModel(user, "Small model");
    expect(source.setModel).toHaveBeenLastCalledWith("a", "small", null);
  });

  test("choosing what is already chosen switches nothing", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large" })],
    });
    await openSession();
    await listed();
    await chooseModel(user, "Large model Default");
    await user.click(agentButton("sample-ready"));
    expect(source.setModel).not.toHaveBeenCalled();
    expect(source.switchAgent).not.toHaveBeenCalled();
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
    ["the effort", "stays open", () => effortSlider()!],
    ["the model", "closes", () => picker()],
  ] as const)(
    "take focus again after a switch of %s by keyboard when the picker %s",
    async (control, after, focused) => {
      const { user, source } = startApp({
        sessions: [session("a", { state: "done", model: "large", mode: "ask" })],
      });
      const pending = deferred<ReturnType<typeof done>>();
      source.setModel.mockReturnValue(pending.promise);
      await openSession();
      await listed();
      await openPicker(user);
      if (control === "the effort") {
        effortSlider()!.focus();
        await user.keyboard("{ArrowRight}");
      } else {
        screen.getByRole("button", { name: "Small model" }).focus();
        await user.keyboard("{Enter}");
      }
      expect(source.setModel).toHaveBeenCalledOnce();
      if (after === "closes") await closePicker(user);
      // A browser takes focus from a control that becomes disabled. jsdom does not.
      act(() => (document.activeElement as HTMLElement).blur());
      expect(document.activeElement).toBe(document.body);
      await act(async () => pending.resolve(done()));
      await waitFor(() => expect(document.activeElement).toBe(focused()));
    },
  );

  test("show a failed switch on the failure line with the server's words, and keep the session's values", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large", thinkingLevel: "low" })],
    });
    source.setModel.mockResolvedValue(failure("The model small is not available to you."));
    await openSession();
    await listed();
    await chooseModel(user, "Small model");
    expect(await screen.findByText("The model small is not available to you.")).toBeTruthy();
    expect(picker().textContent).toBe("Large modelLow");
    expect(chosen()).toEqual(["Large model Default"]);
    expect(effort()).toBe("Low");
    expect(picker().disabled).toBe(false);
  });

  test.each(["working", "needs-you"] as const)(
    "work while the agent works, in the state %s",
    async (state) => {
      const { user, source } = startApp({
        sessions: [
          state === "working"
            ? session("a", { state, model: "large" })
            : needing("a", "approval", undefined, { model: "large" }),
        ],
      });
      await openSession();
      await listed();
      await chooseModel(user, "Small model");
      expect(source.setModel).toHaveBeenCalledWith("a", "small", null);
    },
  );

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

  test("start on the default model and send no model or level", async () => {
    const { user, send } = await newSession();
    await openPicker(user);
    expect(chosen()).toEqual(["Large model Default"]);
    expect(effort()).toBe("Not set");
    expect(await send()).toMatchObject({ model: null, thinkingLevel: null });
  });

  test("send the model and level chosen", async () => {
    const { user, send } = await newSession();
    await chooseModel(user, "Large model Default");
    expect(effort()).toBe("Not set");
    await setHigh(user);
    expect(await send()).toMatchObject({ agent: "one", model: "large", thinkingLevel: "high" });
  });

  test("put the level back to not set each time the model changes", async () => {
    const { user } = await newSession();
    await setHigh(user);
    await chooseModel(user, "Small model");
    expect(effortSlider()).toBeNull();
    await chooseModel(user, "Large model Default");
    expect(effort()).toBe("Not set");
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

  test("ask for the models of the agent chosen, and drop a reply for the agent left", async () => {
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
  });

  test("drop a reply that a newer listing of the same agent has passed", async () => {
    const { user, source } = await newSession();
    const old = deferred<ReturnType<typeof ok<readonly Model[]>>>();
    source.listModels.mockReturnValueOnce(old.promise);
    act(() => source.reconnect());
    await waitFor(() => expect(source.listModels.mock.calls.length).toBeGreaterThan(2));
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

  test("show the failure of the list with Try again", async () => {
    const app = startApp({ sessions: [], agents: two, models });
    app.source.listModels.mockResolvedValueOnce(failure("Could not list."));
    await waitFor(() => expect(pickerName()).toContain("one"));
    const dialog = await openPicker(app.user);
    expect(await dialog.findByText("Could not list.")).toBeTruthy();
    await app.user.click(dialog.getByRole("button", { name: "Try again" }));
    await listed();
  });

  test("are absent for an agent that offers no models, and the start sends none", async () => {
    const { user, send, source } = await newSession();
    await chooseAgent(user, "plain");
    expect(await screen.findByText("This agent uses its default model.")).toBeTruthy();
    expect(modelRows()).toEqual([]);
    expect(effortSlider()).toBeNull();
    expect(source.listModels).not.toHaveBeenCalledWith("plain");
    expect(await send()).toMatchObject({ agent: "plain", model: null, thinkingLevel: null });
  });
});
