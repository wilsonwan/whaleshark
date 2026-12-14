import { act, screen, waitFor, within } from "@testing-library/react";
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
import { session } from "../test/sessions";
import { ok } from "../sessions/project-actions";

const modelPicker = () => screen.queryByRole("combobox", { name: "Model" });
const thinkingPicker = () => screen.queryByRole("combobox", { name: "Thinking" });
const optionNames = () => screen.getAllByRole("option").map((option) => option.textContent);

async function listed() {
  await waitFor(() => expect(modelPicker()).not.toBeNull());
  await waitFor(() => expect(modelPicker()!.hasAttribute("data-disabled")).toBe(false));
}

async function choose(
  user: ReturnType<typeof startApp>["user"],
  picker: HTMLElement,
  name: string | RegExp,
) {
  await user.click(picker);
  await user.click(await screen.findByRole("option", { name }));
}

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
    const { source } = startApp({
      sessions: [session("a", { state: "done", model: "large" })],
      agents: [agentWith("sample-ready", { ...allCapabilities, models: false })],
    });
    await openSession();
    await screen.findByRole("textbox", { name: "Message" });
    await act(async () => {});
    expect(modelPicker()).toBeNull();
    expect(thinkingPicker()).toBeNull();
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

  test("list Default, with the default model's name, then each model with its description", async () => {
    const { user } = startApp({ sessions: [session("a", { state: "done" })] });
    await openSession();
    await listed();
    expect(modelPicker()!.textContent).toBe("Default (Large model)");
    await user.click(modelPicker()!);
    await screen.findAllByRole("option");
    expect(optionNames()).toEqual([
      "Default (Large model)",
      "Small modelQuick and cheap",
      "Large model",
    ]);
  });

  test("say plain Default when the list marks no model as the default", async () => {
    const { user } = startApp({
      sessions: [session("a", { state: "done" })],
      models: { "sample-ready": sampleModels.map((model) => ({ ...model, isDefault: false })) },
    });
    await openSession();
    await listed();
    expect(modelPicker()!.textContent).toBe("Default");
    await user.click(modelPicker()!);
    await screen.findAllByRole("option");
    expect(optionNames()[0]).toBe("Default");
  });

  test("show the current model's id, disabled and busy, while the list is on its way", async () => {
    const { source } = startApp({ sessions: [session("a", { state: "done", model: "large" })] });
    const pending = deferred<ReturnType<typeof ok<readonly Model[]>>>();
    source.listModels.mockReturnValue(pending.promise);
    await openSession();
    const picker = await screen.findByRole("combobox", { name: "Model" });
    expect(picker.textContent).toBe("large");
    expect(picker.hasAttribute("data-disabled")).toBe(true);
    expect(picker.getAttribute("aria-busy")).toBe("true");
    await act(async () => pending.resolve(ok(sampleModels)));
    await waitFor(() => expect(modelPicker()!.textContent).toBe("Large model"));
    expect(modelPicker()!.hasAttribute("data-disabled")).toBe(false);
  });

  test("show the list's failure with Try again, and the current model's id", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large" })],
    });
    source.listModels.mockResolvedValueOnce(failure("The agent could not list its models."));
    await openSession();
    await waitFor(() => expect(modelPicker()).not.toBeNull());
    await waitFor(() => expect(modelPicker()!.hasAttribute("data-disabled")).toBe(false));
    expect(modelPicker()!.textContent).not.toMatch(/^Default/);
    await user.click(modelPicker()!);
    expect(await screen.findByText("The agent could not list its models.")).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(source.listModels).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(modelPicker()!.textContent).toBe("Large model"));
    expect(screen.queryByText("The agent could not list its models.")).toBeNull();
  });

  test("reach Try again from the keyboard", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large" })],
    });
    source.listModels.mockResolvedValueOnce(failure("Nope."));
    await openSession();
    await waitFor(() => expect(modelPicker()!.hasAttribute("data-disabled")).toBe(false));
    modelPicker()!.focus();
    await user.keyboard("{Enter}");
    await screen.findByText("Nope.");
    const listed = screen.getAllByRole("option").find((option) => option.ariaSelected === "true");
    await waitFor(() => expect(document.activeElement).toBe(listed));
    await user.tab();
    expect(document.activeElement).toBe(await screen.findByRole("button", { name: "Try again" }));
  });

  test("show a model the list no longer holds by its id, and list the others", async () => {
    const { user } = startApp({ sessions: [session("a", { state: "done", model: "retired" })] });
    await openSession();
    await waitFor(() => expect(modelPicker()?.textContent).toBe("retired"));
    await user.click(modelPicker()!);
    await screen.findAllByRole("option");
    expect(optionNames()).toEqual([
      "Default (Large model)",
      "retired",
      "Small modelQuick and cheap",
      "Large model",
    ]);
  });

  test("show the thinking picker only for a chosen model with levels", async () => {
    const { source } = startApp({ sessions: [session("a", { state: "done" })] });
    await openSession();
    await listed();
    expect(thinkingPicker()).toBeNull();
    act(() => source.put({ sessions: [session("a", { state: "done", model: "small" })] }));
    expect(thinkingPicker()).toBeNull();
    act(() => source.put({ sessions: [session("a", { state: "done", model: "large" })] }));
    expect(thinkingPicker()).not.toBeNull();
    expect(thinkingPicker()!.textContent).toBe("Default");
    act(() =>
      source.put({
        sessions: [session("a", { state: "done", model: "large", thinkingLevel: "high" })],
      }),
    );
    expect(thinkingPicker()!.textContent).toBe("High");
  });

  test("list the model's levels in order after Default", async () => {
    const { user } = startApp({ sessions: [session("a", { state: "done", model: "large" })] });
    await openSession();
    await waitFor(() => expect(thinkingPicker()).not.toBeNull());
    await user.click(thinkingPicker()!);
    await screen.findAllByRole("option");
    expect(optionNames()).toEqual(["Default", "Low", "Medium", "High"]);
  });

  test("switch the model with the session's level kept when the new model offers it", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large", thinkingLevel: "high" })],
      models: { "sample-ready": [...sampleModels, large()] },
    });
    await openSession();
    await waitFor(() => expect(modelPicker()!.textContent).toBe("Large model"));
    await choose(user, modelPicker()!, /^Large two/);
    expect(source.setModel).toHaveBeenCalledExactlyOnceWith("a", "large-2", "high");
  });

  test("switch the model with the level reset when the new model lacks it, or has none", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large", thinkingLevel: "medium" })],
      models: { "sample-ready": [...sampleModels, large()] },
    });
    await openSession();
    await waitFor(() => expect(modelPicker()!.textContent).toBe("Large model"));
    await choose(user, modelPicker()!, /^Large two/);
    expect(source.setModel).toHaveBeenLastCalledWith("a", "large-2", null);
    await waitFor(() => expect(modelPicker()!.hasAttribute("data-disabled")).toBe(false));
    await choose(user, modelPicker()!, /^Small model/);
    expect(source.setModel).toHaveBeenLastCalledWith("a", "small", null);
  });

  test("switch to the default model with no level", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large", thinkingLevel: "low" })],
    });
    await openSession();
    await waitFor(() => expect(modelPicker()!.textContent).toBe("Large model"));
    await choose(user, modelPicker()!, /^Default/);
    expect(source.setModel).toHaveBeenCalledExactlyOnceWith("a", null, null);
  });

  test("switch the level with the session's model", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large" })],
    });
    await openSession();
    await waitFor(() => expect(thinkingPicker()).not.toBeNull());
    await choose(user, thinkingPicker()!, "Low");
    expect(source.setModel).toHaveBeenCalledExactlyOnceWith("a", "large", "low");
    act(() =>
      source.put({
        sessions: [session("a", { state: "done", model: "large", thinkingLevel: "low" })],
      }),
    );
    await waitFor(() => expect(thinkingPicker()!.hasAttribute("data-disabled")).toBe(false));
    await choose(user, thinkingPicker()!, "Default");
    expect(source.setModel).toHaveBeenLastCalledWith("a", "large", null);
  });

  test("choosing what is already chosen switches nothing", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large" })],
    });
    await openSession();
    await waitFor(() => expect(modelPicker()!.textContent).toBe("Large model"));
    await choose(user, modelPicker()!, /^Large model/);
    expect(source.setModel).not.toHaveBeenCalled();
  });

  test("both are busy and disabled while a switch runs, and show what the source reports after", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large" })],
    });
    const pending = deferred<ReturnType<typeof done>>();
    source.setModel.mockReturnValue(pending.promise);
    await openSession();
    await waitFor(() => expect(modelPicker()!.textContent).toBe("Large model"));
    await choose(user, modelPicker()!, /^Small model/);
    for (const picker of [modelPicker()!, thinkingPicker()!]) {
      expect(picker.hasAttribute("data-disabled")).toBe(true);
      expect(picker.getAttribute("aria-busy")).toBe("true");
    }
    expect(modelPicker()!.textContent).toBe("Large model");
    act(() => source.put({ sessions: [session("a", { state: "done", model: "small" })] }));
    await act(async () => pending.resolve(done()));
    expect(modelPicker()!.textContent).toBe("Small model");
    expect(modelPicker()!.hasAttribute("data-disabled")).toBe(false);
    expect(thinkingPicker()).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(modelPicker()));
  });

  test("do not switch twice while one switch runs", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large" })],
    });
    source.setModel.mockReturnValue(new Promise(() => {}));
    await openSession();
    await waitFor(() => expect(modelPicker()!.textContent).toBe("Large model"));
    await choose(user, modelPicker()!, /^Small model/);
    await user.click(thinkingPicker()!);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(source.setModel).toHaveBeenCalledTimes(1);
  });

  test("show a failed switch on the failure line with the server's words, and keep the session's values", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done", model: "large", thinkingLevel: "low" })],
    });
    source.setModel.mockResolvedValue(failure("The model small is not available to you."));
    await openSession();
    await waitFor(() => expect(modelPicker()!.textContent).toBe("Large model"));
    await choose(user, modelPicker()!, /^Small model/);
    expect(await screen.findByText("The model small is not available to you.")).toBeTruthy();
    expect(modelPicker()!.textContent).toBe("Large model");
    expect(thinkingPicker()!.textContent).toBe("Low");
    expect(modelPicker()!.hasAttribute("data-disabled")).toBe(false);
  });

  test.each(["working", "needs-you"] as const)(
    "work while the agent works, in the state %s",
    async (state) => {
      const { user, source } = startApp({
        sessions: [session("a", { state: "working", model: "large" })],
      });
      if (state === "needs-you")
        source.put({ sessions: [session("a", { state: "working", model: "large" })] });
      await openSession();
      await waitFor(() => expect(modelPicker()!.textContent).toBe("Large model"));
      await choose(user, modelPicker()!, /^Small model/);
      expect(source.setModel).toHaveBeenCalledWith("a", "small", null);
    },
  );

  test("draw a model's name and description as text with hidden characters made visible, cut to a limit", async () => {
    const long = "n".repeat(200);
    const { user } = startApp({
      sessions: [session("a", { state: "done" })],
      models: {
        "sample-ready": [
          {
            id: "odd",
            name: `Odd‮model ${long}`,
            description: `d‮${"e".repeat(500)}`,
            isDefault: false,
            levels: [],
          },
        ],
      },
    });
    await openSession();
    await listed();
    await user.click(modelPicker()!);
    const option = await screen.findByRole("option", { name: /^Odd/ });
    expect(option.querySelectorAll("[data-hidden-character='U+202E']")).toHaveLength(2);
    expect(option.textContent!.length).toBeLessThan(500);
    expect(option.textContent).toContain("…");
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

  async function newSession(agents = two) {
    const app = startApp({ sessions: [], agents, models });
    const starts = vi.spyOn(app.source, "startSession").mockResolvedValue({
      outcome: "started",
      session: "started",
    });
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Agent" }).textContent).toBe("one"),
    );
    await waitFor(() => expect(modelPicker()?.hasAttribute("data-disabled")).toBe(false));
    return { ...app, starts };
  }

  test("start on Default and send no model or level", async () => {
    const { user, starts } = await newSession();
    expect(modelPicker()!.textContent).toBe("Default (Large model)");
    expect(thinkingPicker()).toBeNull();
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Go{Enter}");
    expect(starts).toHaveBeenCalledWith(
      expect.objectContaining({ model: null, thinkingLevel: null }),
    );
  });

  test("send the model and level chosen, and show the thinking picker on Default for the new model", async () => {
    const { user, starts } = await newSession();
    await choose(user, modelPicker()!, /^Large model/);
    expect(thinkingPicker()!.textContent).toBe("Default");
    await choose(user, thinkingPicker()!, "High");
    expect(thinkingPicker()!.textContent).toBe("High");
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Go{Enter}");
    expect(starts).toHaveBeenCalledWith(
      expect.objectContaining({ agent: "one", model: "large", thinkingLevel: "high" }),
    );
  });

  test("put the level back on Default each time the model changes", async () => {
    const { user } = await newSession();
    await choose(user, modelPicker()!, /^Large model/);
    await choose(user, thinkingPicker()!, "High");
    await choose(user, modelPicker()!, /^Small model/);
    expect(thinkingPicker()).toBeNull();
    await choose(user, modelPicker()!, /^Large model/);
    expect(thinkingPicker()!.textContent).toBe("Default");
  });

  test("put both back on Default each time the agent changes, even to an agent chosen before", async () => {
    const { user, starts } = await newSession();
    await choose(user, modelPicker()!, /^Large model/);
    await choose(user, screen.getByRole("combobox", { name: "Agent" }), "two");
    await waitFor(() => expect(modelPicker()?.hasAttribute("data-disabled")).toBe(false));
    expect(modelPicker()!.textContent).toBe("Default");
    await choose(user, screen.getByRole("combobox", { name: "Agent" }), "one");
    await waitFor(() => expect(modelPicker()?.hasAttribute("data-disabled")).toBe(false));
    expect(modelPicker()!.textContent).toBe("Default (Large model)");
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Go{Enter}");
    expect(starts).toHaveBeenCalledWith(
      expect.objectContaining({ model: null, thinkingLevel: null }),
    );
  });

  test("ask for the models of the agent chosen, and drop a reply for the agent left", async () => {
    const { user, source } = await newSession();
    expect(source.listModels).toHaveBeenCalledWith("one");
    const slow = deferred<ReturnType<typeof ok<readonly Model[]>>>();
    source.listModels.mockReturnValueOnce(slow.promise);
    await choose(user, screen.getByRole("combobox", { name: "Agent" }), "two");
    await waitFor(() => expect(source.listModels).toHaveBeenLastCalledWith("two"));
    await choose(user, screen.getByRole("combobox", { name: "Agent" }), "one");
    await waitFor(() => expect(modelPicker()?.textContent).toBe("Default (Large model)"));
    await act(async () =>
      slow.resolve(ok([large({ id: "stale", name: "Stale", isDefault: true })])),
    );
    expect(modelPicker()!.textContent).toBe("Default (Large model)");
  });

  test("drop a reply that a newer listing of the same agent has passed", async () => {
    const { user, source } = await newSession();
    const old = deferred<ReturnType<typeof ok<readonly Model[]>>>();
    source.listModels.mockReturnValueOnce(old.promise);
    act(() => source.reconnect());
    await waitFor(() => expect(source.listModels).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(modelPicker()?.textContent).toBe("Default (Large model)"));
    await act(async () =>
      old.resolve(ok([large({ id: "stale", name: "Stale", isDefault: true })])),
    );
    expect(modelPicker()!.textContent).toBe("Default (Large model)");
    await user.click(modelPicker()!);
    await screen.findAllByRole("option");
    expect(optionNames()).not.toContain("Stale");
  });

  test("keep the choice while the list loads again, and send it", async () => {
    const { user, source, starts } = await newSession();
    await choose(user, modelPicker()!, /^Large model/);
    await choose(user, thinkingPicker()!, "High");
    const reloading = deferred<ReturnType<typeof ok<readonly Model[]>>>();
    source.listModels.mockReturnValue(reloading.promise);
    act(() => source.reconnect());
    await waitFor(() => expect(modelPicker()!.hasAttribute("data-disabled")).toBe(true));
    expect(modelPicker()!.textContent).not.toMatch(/^Default/);
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Go{Enter}");
    expect(starts).toHaveBeenCalledWith(
      expect.objectContaining({ model: "large", thinkingLevel: "high" }),
    );
  });

  test("show the failure of the list with Try again", async () => {
    const app = startApp({ sessions: [], agents: two, models });
    app.source.listModels.mockResolvedValueOnce(failure("Could not list."));
    await waitFor(() => expect(modelPicker()?.hasAttribute("data-disabled")).toBe(false));
    await app.user.click(modelPicker()!);
    expect(await screen.findByText("Could not list.")).toBeTruthy();
    await app.user.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(modelPicker()?.textContent).toBe("Default (Large model)"));
  });

  test("are absent for an agent that offers no models, and the start sends none", async () => {
    const { user, starts, source } = await newSession();
    await choose(user, screen.getByRole("combobox", { name: "Agent" }), "plain");
    await waitFor(() => expect(modelPicker()).toBeNull());
    expect(thinkingPicker()).toBeNull();
    expect(source.listModels).not.toHaveBeenCalledWith("plain");
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Go{Enter}");
    expect(starts).toHaveBeenCalledWith(
      expect.objectContaining({ agent: "plain", model: null, thinkingLevel: null }),
    );
  });

  test("sit after the permission mode picker", async () => {
    await newSession();
    const mode = screen.getByRole("combobox", { name: "Permission mode" });
    expect(
      mode.compareDocumentPosition(modelPicker()!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      within(document.body)
        .getAllByRole("combobox")
        .map((c) => c.getAttribute("aria-label")),
    ).toEqual(["Project", "Agent", "Permission mode", "Model"]);
  });
});
