import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { CloudProvider } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { createMockDictationSource, sampleDictation } from "../dictation/mock-source";
import { createDictationServerSource } from "../dictation/server-source";
import type { DictationSource } from "../dictation/source";
import { failed, type Outcome } from "../sessions/project-actions";
import { createServerSource } from "../sessions/server-source";
import { openSettings } from "../shell/overlays";
import { deferred, done } from "../test/agents";
import { renderApp } from "../test/app";
import { connectedState, fakeServer } from "../test/server";

const local = "On this machine (local model)";
const custom = "Custom (OpenAI-compatible)";
const address = "https://example.test/v1";
const where = () => screen.getByRole("combobox", { name: "Where speech is transcribed" });
async function pick(user: ReturnType<typeof renderApp>["user"], name: string) {
  await user.click(where());
  await user.click(await screen.findByRole("option", { name }));
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const input = (name: string) =>
  screen.getByLabelText<HTMLInputElement>(name, { selector: "input" });
const checked = (name: string) => expect(where().textContent).toBe(name);
const dialog = (name: string) => screen.findByRole("dialog", { name });
const edit = (name: string, value: string) => {
  const field = input(name);
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
};
const mock = () => createMockDictationSource({ ticker: () => () => {} });
async function open(dictation: DictationSource) {
  const { user } = renderApp({ dictation });
  act(() => openSettings("dictation"));
  await dialog("Dictation");
  return user;
}
async function selected(provider: CloudProvider = "openai") {
  const source = mock();
  await source.configure({ provider });
  if (provider !== "custom") await source.consent({ provider, given: true });
  const user = await open(source);
  return { source, user };
}

test.each([
  ["OpenAI", "openai"],
  ["xAI", "xai"],
  ["Groq", "groq"],
  ["OpenRouter", "openrouter"],
] as const)(
  "choosing %s requires explicit consent once on this machine",
  async (name, provider) => {
    const source = mock();
    const original = source.consent;
    const configure = vi.spyOn(source, "configure");
    const consent = vi.spyOn(source, "consent");
    const user = await open(source);
    const title = `Send dictation to ${name}?`;
    await pick(user, name);
    const popup = await dialog(title);
    expect(popup.textContent).toContain("recorded audio and the terms of your word list");
    expect(popup.textContent).toContain("Silence is removed first.");
    expect(popup.textContent).toContain("No audio or word list is sent until you dictate.");
    await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
    await user.tab();
    expect(document.activeElement).toBe(button("Allow"));
    await user.tab();
    await waitFor(() => expect(popup.contains(document.activeElement)).toBe(true));
    await user.click(button("Cancel"));
    checked(local);
    expect(consent).not.toHaveBeenCalled();
    expect(configure).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(where()));
    await pick(user, name);
    await dialog(title);
    const gate = deferred<Outcome<void>>();

    consent.mockImplementationOnce(async (params) => {
      await gate.promise;
      return original(params);
    });
    await user.click(button("Allow"));
    expect(consent).toHaveBeenCalledExactlyOnceWith({ provider, given: true });
    expect(configure).not.toHaveBeenCalled();
    await act(async () => gate.resolve(done()));
    expect(configure).toHaveBeenCalledExactlyOnceWith({ provider });
    checked(name);
    await waitFor(() => expect(document.activeElement).toBe(where()));
    expect(screen.getByText("Allowed")).toBeTruthy();
    await pick(user, local);
    checked(local);
    await pick(user, name);
    checked(name);
    expect(consent).toHaveBeenCalledOnce();
    expect(configure.mock.calls).toEqual([[{ provider }], [{ provider: "local" }], [{ provider }]]);
    expect(mock().state()).toMatchObject({
      state: {
        cloud: {
          provider: "local",
          providers: expect.arrayContaining([
            expect.objectContaining({ id: provider, consented: false }),
          ]),
        },
      },
    });
  },
);

test("keyboard selection and Escape return to the select without granting consent", async () => {
  const source = mock();
  const user = await open(source);
  act(() => where().focus());
  await user.keyboard("{Enter}");
  await screen.findByRole("option", { name: "OpenAI" });
  await user.keyboard("OpenAI{ArrowDown}{Enter}");
  await dialog("Send dictation to OpenAI?");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(where()));
  checked(local);
});

test("the cloud group is absent on an older machine", async () => {
  const source = mock();
  source.update({ cloud: undefined });
  await open(source);
  expect(screen.queryByText("Transcription")).toBeNull();
  expect(screen.getByRole("radio", { name: "Cohere Transcribe 2 Nano" })).toBeTruthy();
});

test("the detector reports automatic download progress and failure", async () => {
  const source = mock();
  const cloud = sampleDictation().cloud!;
  source.update({
    cloud: { ...cloud, voiceDetection: { state: "downloading", received: 1, total: 4 } },
  });
  await open(source);
  expect(screen.getByText(/Downloading 25%/)).toBeTruthy();
  act(() =>
    source.update({
      cloud: {
        ...cloud,
        voiceDetection: { state: "failed", message: "Detector\u0000 failed", code: "failed" },
      },
    }),
  );
  expect(screen.getByText(/Detector failed/).closest('[role="alert"]')).toBeTruthy();
});

test("key entry is write-only, clears on every attempt and asks before removal", async () => {
  const { source, user } = await selected();
  const setKey = vi.spyOn(source, "setKey");
  const removeKey = vi.spyOn(source, "removeKey");
  const secret = "d".repeat(1024);
  expect(screen.getByText("No key")).toBeTruthy();
  await user.click(button("Set key…"));
  const field = input("API key");
  expect(field.type).toBe("password");
  expect(field.autocomplete).toBe("off");
  expect(field.getAttribute("spellcheck")).toBe("false");
  for (const bad of ["", "two words", "é", secret + "a"]) {
    fireEvent.change(field, { target: { value: bad } });
    await user.click(button("Save"));
    expect(field.value).toBe("");
    expect(screen.getByText(/printable ASCII/)).toBeTruthy();
    expect(setKey).not.toHaveBeenCalled();
  }
  fireEvent.change(field, { target: { value: "  " + secret + "  " } });
  const gate = deferred<Outcome<void>>();
  setKey.mockReturnValueOnce(gate.promise);
  const save = button("Save");
  await user.click(save);
  expect(field.value).toBe("");
  fireEvent.click(save);
  expect(setKey).toHaveBeenCalledExactlyOnceWith({ provider: "openai", key: secret });
  await act(async () => gate.resolve(failed("refused " + secret)));
  expect(screen.getByText("Could not save the key.")).toBeTruthy();
  expect(document.body.innerHTML.includes(secret)).toBe(false);
  expect(JSON.stringify(localStorage).includes(secret)).toBe(false);
  expect(JSON.stringify(source.state()).includes(secret)).toBe(false);
  await user.click(button("Set key…"));
  const next = input("API key");
  fireEvent.change(next, { target: { value: "x" } });
  await user.click(button("Save"));
  expect(next.value).toBe("");
  expect(screen.getByText("Key set")).toBeTruthy();
  await pick(user, local);
  await pick(user, "OpenAI");
  expect(screen.getByText("Key set")).toBeTruthy();
  await user.click(button("Remove key"));
  await dialog("Remove the OpenAI key from this server?");
  await user.keyboard("{Escape}");
  expect(removeKey).not.toHaveBeenCalled();
  await user.click(button("Remove key"));
  await user.click(button("Remove"));
  expect(removeKey).toHaveBeenCalledExactlyOnceWith({ provider: "openai" });
  expect(screen.getByText("No key")).toBeTruthy();
  checked("OpenAI");
  expect(screen.getByText("Allowed")).toBeTruthy();
  expect(setKey).toHaveBeenCalledTimes(2);
});

test("Escape and a change of provider discard the password", async () => {
  const { source, user } = await selected();
  const setKey = vi.spyOn(source, "setKey");
  for (const action of ["escape", "external"]) {
    await user.click(button("Set key…"));
    const field = input("API key");
    fireEvent.change(field, { target: { value: "dummy-password" } });
    if (action === "escape") {
      await user.keyboard("{Escape}");
      await waitFor(() => expect(document.activeElement).toBe(button("Set key…")));
    } else {
      await act(async () => {
        await source.configure({ provider: "groq" });
      });
      checked("Groq");
    }
    expect(field.value).toBe("");
    expect(screen.queryByLabelText("API key")).toBeNull();
    expect(setKey).not.toHaveBeenCalled();
  }
});

test("model saves on blur, keeps refused text and sends only this provider", async () => {
  const { source, user } = await selected("groq");
  const configure = vi.spyOn(source, "configure");
  const field = input("Model");
  expect(field.value).toBe("whisper-large-v3-turbo");
  for (const value of ["", "a b", "a".repeat(201)]) {
    edit("Model", value);
    expect(field.value).toBe(value);
    expect(screen.getByText(/1 to 200/)).toBeTruthy();
  }
  expect(configure).not.toHaveBeenCalled();
  const model = "a._/:-" + "1".repeat(194);
  source.failNext("Bad\u0001" + "🐳".repeat(300));
  await user.click(field);
  fireEvent.change(field, { target: { value: model } });
  expect(configure).not.toHaveBeenCalled();
  await user.tab();
  expect(configure).toHaveBeenCalledExactlyOnceWith({ cloudModels: { groq: model } });
  expect(screen.getByText("Bad" + "🐳".repeat(297))).toBeTruthy();
  expect(field.value).toBe(model);
  await act(async () => edit("Model", "x"));
  expect(configure).toHaveBeenLastCalledWith({ cloudModels: { groq: "x" } });
  expect(screen.queryByText(/^Bad/)).toBeNull();
  const fallback = screen.getByRole("switch", {
    name: "If the provider fails, use the local model",
  });
  expect(fallback.getAttribute("aria-checked")).toBe("false");
  expect(screen.getByText("The local model must be downloaded")).toBeTruthy();
  await user.click(fallback);
  expect(configure).toHaveBeenLastCalledWith({ cloudFallback: true });
  expect(fallback.getAttribute("aria-checked")).toBe("true");
});

test("Custom waits for both successful replies and matching values before consent", async () => {
  const source = mock();
  const save = source.configure;
  const configure = vi.spyOn(source, "configure");
  const consent = vi.spyOn(source, "consent");
  const user = await open(source);
  await pick(user, custom);
  expect(input("Model").value).toBe("");
  expect(input("Address").value).toBe("");
  expect(screen.getByText(/audio\/transcriptions/)).toBeTruthy();
  edit("Address", "x".repeat(2049));
  expect(screen.getByText(/1 to 2,048/)).toBeTruthy();
  expect(configure).not.toHaveBeenCalled();
  source.failNext("That host was refused.");
  await act(async () => edit("Address", address));
  expect(input("Address").value).toBe(address);
  expect(screen.getByText("That host was refused.")).toBeTruthy();
  const gate = deferred<Outcome<void>>();
  configure.mockReturnValueOnce(gate.promise);
  edit("Address", address);
  await act(async () => edit("Model", "test:1"));
  expect(configure.mock.calls).toEqual([
    [{ customAddress: address }],
    [{ customAddress: address }],
    [{ cloudModels: { custom: "test:1" } }],
  ]);
  expect(screen.queryByText("Allow")).toBeNull();
  await act(async () => gate.resolve(done()));
  expect(screen.queryByText("Allow")).toBeNull();
  await act(async () => {
    await save({ customAddress: address });
  });
  const popup = await dialog("Send dictation to Custom?");
  expect(within(popup).getByText(address)).toBeTruthy();
  await user.click(button("Cancel"));
  checked(local);
  expect(consent).not.toHaveBeenCalled();
  await pick(user, custom);
  await dialog("Send dictation to Custom?");
  await user.click(button("Allow"));
  expect(consent).toHaveBeenCalledExactlyOnceWith({ provider: "custom", given: true, address });
  expect(configure).toHaveBeenLastCalledWith({ provider: "custom" });
  checked(custom);
});

test("an incomplete selected Custom stays blocked after Cancel, and changing its address requires fresh consent", async () => {
  const { source, user } = await selected("custom");
  const consent = vi.spyOn(source, "consent");
  await act(async () => {
    await source.setKey({ provider: "custom", key: "dummy" });
  });
  await act(async () => edit("Model", "a"));
  expect(screen.queryByText("Allow")).toBeNull();
  await act(async () => edit("Address", address));
  await dialog("Send dictation to Custom?");
  expect(screen.getByText(/saved Custom key will be sent/)).toBeTruthy();
  await user.click(button("Cancel"));
  checked(custom);
  expect(input("Model").value).toBe("a");
  expect(screen.getByText("Not allowed")).toBeTruthy();
  await user.click(button("Allow…"));
  await user.click(button("Allow"));
  expect(screen.getByText("Allowed")).toBeTruthy();
  const next = address + "🐳".repeat(2048 - address.length);
  await act(async () => edit("Address", next));
  const popup = await dialog("Send dictation to Custom?");
  expect(within(popup).getByText(next)).toBeTruthy();
  await act(async () => {
    await source.configure({ customAddress: address + "/elsewhere" });
  });
  expect(screen.queryByText("Allow")).toBeNull();
  expect(input("Address").value).toBe(address + "/elsewhere");
  expect(screen.getByText("Not allowed")).toBeTruthy();
  expect(consent).toHaveBeenCalledExactlyOnceWith({ provider: "custom", given: true, address });
});

test.each(["consent", "choice"])(
  "a refused %s leaves the confirmed choice and consent intact",
  async (step) => {
    const source = mock();
    const user = await open(source);
    const consent = vi.spyOn(source, "consent");
    const configure = vi.spyOn(source, "configure");
    await pick(user, "xAI");
    if (step === "choice") configure.mockResolvedValueOnce(failed("Refused."));
    else source.failNext("Refused.");
    await user.click(button("Allow"));
    expect(screen.getByText("Refused.")).toBeTruthy();
    checked(local);
    expect(configure).toHaveBeenCalledTimes(step === "choice" ? 1 : 0);
    await pick(user, "xAI");
    if (step === "choice") checked("xAI");
    else await dialog("Send dictation to xAI?");
    expect(consent).toHaveBeenCalledOnce();
  },
);

test.each(["withdraw", "local", "success"])(
  "withdrawal follows the machine after %s",
  async (step) => {
    const { source, user } = await selected();
    const consent = vi.spyOn(source, "consent");
    const configure = vi.spyOn(source, "configure");
    if (step === "withdraw") source.failNext("Cannot withdraw.");
    if (step === "local") configure.mockResolvedValueOnce(failed("Cannot switch."));
    await user.click(button("Withdraw"));
    expect(consent).toHaveBeenCalledExactlyOnceWith({ provider: "openai", given: false });
    if (step === "withdraw") {
      expect(configure).not.toHaveBeenCalled();
      expect(screen.getByText("Allowed")).toBeTruthy();
      expect(screen.getByText("Cannot withdraw.")).toBeTruthy();
    } else {
      expect(configure).toHaveBeenCalledExactlyOnceWith({ provider: "local" });
      if (step === "local") {
        expect(screen.getByText("Not allowed")).toBeTruthy();
        expect(screen.getByText("Cannot switch.")).toBeTruthy();
        checked("OpenAI");
      } else checked(local);
    }
  },
);

test.each(["disconnect", "change"])(
  "a late Allow after %s never selects a provider",
  async (action) => {
    const fake = fakeServer(connectedState(1, "0", ["dictation"]));
    const source = createDictationServerSource(fake.server);
    const user = await open(source);
    await waitFor(() => expect(fake.waiting()).toContain("dictation.subscribe"));
    const initial = sampleDictation();
    await act(async () =>
      fake.replyTo("dictation.subscribe", { outcome: "result", connection: 1, result: initial }),
    );
    await pick(user, "OpenAI");
    await user.click(button("Allow"));
    expect(fake.waiting()).toEqual(["dictation.consent"]);
    if (action === "disconnect") {
      act(() => fake.setState(connectedState(2, "0", ["dictation"])));
      await act(async () =>
        fake.replyTo("dictation.subscribe", { outcome: "result", connection: 2, result: initial }),
      );
    } else {
      act(() =>
        fake.emit({
          kind: "event",
          connection: 1,
          name: "dictation.changed",
          data: { ...initial, cloud: { ...initial.cloud!, provider: "groq" } },
        }),
      );
    }
    await act(async () =>
      fake.replyTo("dictation.consent", { outcome: "result", connection: 1, result: {} }),
    );
    expect(fake.waiting()).toEqual([]);
    checked(action === "disconnect" ? local : "Groq");
    source.close();
  },
);

test.each(["editing", "saving"])(
  "a machine switch while %s a key discards it even if the connection number is reused",
  async (step) => {
    const first = connectedState(1, "0", ["dictation"], "one");
    const fake = fakeServer(first);
    const source = createDictationServerSource(fake.server);
    const user = await open(source);
    const state = sampleDictation();
    state.cloud!.provider = "openai";
    const subscribe = async () =>
      act(async () =>
        fake.replyTo("dictation.subscribe", { outcome: "result", connection: 1, result: state }),
      );
    await subscribe();
    await user.click(button("Set key…"));
    const field = input("API key");
    const key = "dummy-only";
    fireEvent.change(field, { target: { value: key } });
    if (step === "saving") {
      await user.click(button("Save"));
      expect(fake.requests[0]?.params).toEqual({ provider: "openai", key });
    }
    act(() => fake.setState(connectedState(1, "0", ["dictation"], "two")));
    expect(field.value).toBe("");
    expect(screen.queryByLabelText("API key")).toBeNull();
    await subscribe();
    if (step === "saving")
      await act(async () =>
        fake.replyTo("dictation.setKey", { outcome: "error", code: "failed", message: key }),
      );
    expect(screen.queryByText("Could not save the key.")).toBeNull();
    expect(screen.getByText("No key")).toBeTruthy();
    expect(fake.waiting()).toEqual([]);
    expect(document.body.innerHTML.includes(key)).toBe(false);
    expect(JSON.stringify(localStorage).includes(key)).toBe(false);
    source.close();
  },
);

test("a late Custom Allow cannot change the provider after an address change", async () => {
  const source = mock();
  await source.configure({ customAddress: address, cloudModels: { custom: "model" } });
  const configure = vi.spyOn(source, "configure");
  const gate = deferred<Outcome<void>>();
  const consent = vi.spyOn(source, "consent").mockReturnValueOnce(gate.promise);
  const user = await open(source);
  await pick(user, custom);
  const allow = button("Allow");
  await user.click(allow);
  fireEvent.click(allow);
  const next = address + "/new";
  await act(async () => {
    await source.configure({ customAddress: next });
  });
  await act(async () => gate.resolve(done()));
  expect(configure).toHaveBeenCalledExactlyOnceWith({ customAddress: next });
  expect(consent).toHaveBeenCalledExactlyOnceWith({ provider: "custom", address, given: true });
  checked(local);
  await pick(user, custom);
  expect(within(await dialog("Send dictation to Custom?")).getByText(next)).toBeTruthy();
});

test("Custom cannot allow an old address during a save or after refusal", async () => {
  const { source, user } = await selected("custom");
  await act(async () => {
    await source.configure({ customAddress: address, cloudModels: { custom: "model" } });
  });
  const gate = deferred<Outcome<void>>();
  const configure = vi.spyOn(source, "configure").mockReturnValueOnce(gate.promise);
  edit("Address", address + "/next");
  fireEvent.blur(input("Address"));
  expect(configure).toHaveBeenCalledOnce();
  expect(button("Allow…").disabled).toBe(true);
  await act(async () => gate.resolve(failed("Refused.")));
  expect(button("Allow…").disabled).toBe(true);
  expect(screen.getByText("Refused.")).toBeTruthy();
  await pick(user, local);
  checked(local);
});

test("the user can tab to the key field, fallback and withdrawal and see a refused removal", async () => {
  const { source, user } = await selected();
  const field = input("Model");
  act(() => field.focus());
  await user.tab();
  expect(document.activeElement).toBe(button("Set key…"));
  await user.keyboard("{Enter}");
  await waitFor(() => expect(document.activeElement).toBe(input("API key")));
  await user.keyboard("dummy{Enter}");
  await waitFor(() => expect(document.activeElement).toBe(button("Set key…")));
  await user.tab();
  expect(document.activeElement).toBe(button("Remove key"));
  source.failNext("dummy");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
  await user.tab();
  await user.keyboard("{Enter}");
  expect(screen.getByText("Could not remove the key.")).toBeTruthy();
  expect(screen.getByText("Key set")).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(button("Remove key")));
  await user.tab();
  expect(document.activeElement).toBe(
    screen.getByRole("switch", { name: "If the provider fails, use the local model" }),
  );
  await user.tab();
  expect(document.activeElement).toBe(button("Withdraw"));
});

test("a matching Custom state does not replace a successful save reply", async () => {
  const source = mock();
  const save = source.configure;
  const gate = deferred<Outcome<void>>();
  const user = await open(source);
  await pick(user, custom);
  await act(async () => edit("Model", "user-model"));
  vi.spyOn(source, "configure").mockReturnValueOnce(gate.promise);
  edit("Address", address);
  await act(async () => {
    await save({ customAddress: address });
  });
  expect(screen.queryByText("Allow")).toBeNull();
  await act(async () => gate.resolve(done()));
  expect(within(await dialog("Send dictation to Custom?")).getByText(address)).toBeTruthy();
});

test("the page follows withdrawal during recording and the saved fallback state after refusal", async () => {
  const { source, user } = await selected();
  const listener = vi.fn();
  await act(async () => {
    await source.setKey({ provider: "openai", key: "dummy" });
    await source.begin(listener, {});
  });
  source.failNext("Switch refused.");
  await user.click(
    screen.getByRole("switch", { name: "If the provider fails, use the local model" }),
  );
  expect(screen.getByText("Switch refused.")).toBeTruthy();
  expect(
    screen
      .getByRole("switch", { name: "If the provider fails, use the local model" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  await user.click(button("Withdraw"));
  expect(listener).toHaveBeenCalledExactlyOnceWith({
    name: "dictation.ended",
    data: { dictation: "sample-1", reason: "cancelled", message: null },
  });
  checked(local);
  expect(source.state()).toMatchObject({
    state: { dictating: false, cloud: { provider: "local" } },
  });
});

test("another client can change the choice and the visible provider list", async () => {
  const { source, user } = await selected();
  await pick(user, "xAI");
  await dialog("Send dictation to xAI?");
  const cloud = sampleDictation().cloud!;
  const providers = cloud.providers.filter((entry) => entry.id === "groq");
  act(() => source.update({ cloud: { ...cloud, providers, provider: "groq" } }));
  expect(screen.queryByText("Allow")).toBeNull();
  checked("Groq");
  expect(input("Model").value).toBe("whisper-large-v3-turbo");
  await user.click(where());
  expect(await screen.findByRole("option", { name: "Groq" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: "OpenAI" })).toBeNull();
});

test("cancelling Custom setup leaves the local choice and saves only completed fields", async () => {
  const source = mock();
  const user = await open(source);
  await pick(user, custom);
  await act(async () => edit("Address", "x"));
  checked(custom);
  expect(screen.getByText("The local model stays in use until setup finishes.")).toBeTruthy();
  expect(source.state()).toMatchObject({ state: { cloud: { provider: "local" } } });
  await user.click(button("Cancel setup"));
  checked(local);
  expect(screen.queryByLabelText("Address")).toBeNull();
  await pick(user, custom);
  expect(input("Address").value).toBe("x");
  edit("Address", "");
  expect(screen.getByText(/1 to 2,048/)).toBeTruthy();
  expect(source.state()).toMatchObject({
    state: { cloud: { customAddress: "x", provider: "local" } },
  });
});

async function desktopPage(initial = sampleDictation()) {
  const fake = fakeServer(connectedState(1, "0", ["dictation"]));
  const source = createDictationServerSource(fake.server);
  const user = await open(source);
  await act(async () =>
    fake.replyTo("dictation.subscribe", { outcome: "result", connection: 1, result: initial }),
  );
  const changed = (state: typeof initial) =>
    fake.emit({ kind: "event", connection: 1, name: "dictation.changed", data: state });
  const reply = async (method: "dictation.configure" | "dictation.consent" | "dictation.setKey") =>
    act(async () => fake.replyTo(method, { outcome: "result", connection: 1, result: {} }));
  return { fake, user, source, changed, reply };
}

function customState(customAddress = address, model = "old") {
  const state = sampleDictation();
  const cloud = state.cloud!;
  cloud.provider = "custom";
  cloud.customAddress = customAddress;
  cloud.providers.find((item) => item.id === "custom")!.model = model;
  return state;
}

test.each(["before", "after"])(
  "a Custom address saved %s Allow leaves the OpenAI choice alone",
  async (order) => {
    const { fake, source, user, changed, reply } = await desktopPage(customState());
    const next = address + "/new";
    edit("Address", next);
    await pick(user, "OpenAI");
    await dialog("Send dictation to OpenAI?");
    await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
    await user.tab();
    expect(document.activeElement).toBe(button("Allow"));
    if (order === "after") await user.keyboard("{Enter}");
    act(() => changed(customState(next)));
    await reply("dictation.configure");
    if (order === "before") {
      expect(screen.queryByRole("dialog", { name: "Send dictation to OpenAI?" })).toBeTruthy();
      expect(document.activeElement).toBe(button("Allow"));
      await user.keyboard("{Enter}");
    }
    expect(fake.waiting()).toEqual(["dictation.consent"]);
    expect(fake.requests[0]?.params).toStrictEqual({ provider: "openai", given: true });
    await reply("dictation.consent");
    expect(fake.waiting()).toEqual(["dictation.configure"]);
    expect(fake.requests[0]?.params).toStrictEqual({ provider: "openai" });
    expect(screen.queryByText("Send dictation to Custom?")).toBeNull();
    source.close();
  },
);

test("remote prompts identify the target while the directory is pending", async () => {
  const remote = {
    ...connectedState(1, "0", ["dictation"], "machine-beta"),
    socket: "machine-beta",
  };
  const fake = fakeServer(remote);
  const source = createServerSource(fake.server);
  const dictation = createDictationServerSource(fake.server);
  const { user } = renderApp({ source, dictation });
  await waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
  const state = sampleDictation();
  state.cloud!.provider = "groq";
  state.cloud!.providers.find((entry) => entry.id === "groq")!.keySet = true;
  await act(async () =>
    fake.replyTo("dictation.subscribe", { outcome: "result", connection: 1, result: state }),
  );
  act(() => openSettings("dictation"));
  await dialog("Dictation");
  await pick(user, "OpenAI");
  expect((await dialog("Send dictation to OpenAI?")).textContent).toContain(
    "When you dictate on machine-beta,",
  );
  await user.click(button("Cancel"));
  await user.click(button("Remove key"));
  expect(await dialog("Remove the Groq key from machine-beta?")).toBeTruthy();
  expect(fake.waiting()).toContain("directory.subscribe");
  source.close();
  dictation.close();
});

test.each([true, false])(
  "consent given=%s finishes on the same machine after leaving Dictation",
  async (given) => {
    const state = sampleDictation();
    if (!given) {
      state.cloud!.provider = "openai";
      state.cloud!.providers.find((entry) => entry.id === "openai")!.consented = true;
    }
    const { fake, user, reply, source } = await desktopPage(state);
    if (given) await pick(user, "OpenAI");
    await user.click(button(given ? "Allow" : "Withdraw"));
    expect(fake.requests[0]?.params).toStrictEqual({ provider: "openai", given });
    await user.click(button("General"));
    await dialog("General");
    await reply("dictation.consent");
    expect(fake.waiting()).toEqual(["dictation.configure"]);
    expect(fake.requests[0]?.params).toStrictEqual({ provider: given ? "openai" : "local" });
    await reply("dictation.configure");
    source.close();
  },
);

test("reopening Dictation while Allow is pending still prevents duplicates and shows a refused choice", async () => {
  const source = mock();
  const user = await open(source);
  const gate = deferred<Outcome<void>>();
  const consent = vi.spyOn(source, "consent").mockReturnValueOnce(gate.promise);
  const configure = vi.spyOn(source, "configure").mockResolvedValueOnce(failed("Choice refused."));
  await pick(user, "Groq");
  await user.click(button("Allow"));
  await user.click(button("General"));
  await user.click(button("Dictation"));
  expect(where().hasAttribute("data-disabled")).toBe(true);
  await act(async () => gate.resolve(done()));
  expect(configure).toHaveBeenCalledExactlyOnceWith({ provider: "groq" });
  expect(consent).toHaveBeenCalledOnce();
  expect(screen.getByText("Choice refused.")).toBeTruthy();
  checked(local);
});

test.each(["Address", "Model"])(
  "an overtaken %s save displays the newest confirmed value and unlocks",
  async (name) => {
    const { source, changed, reply } = await desktopPage(customState());
    const mine = name === "Address" ? address + "/mine" : "mine";
    const latest = name === "Address" ? address + "/latest" : "latest";
    edit(name, mine);
    const update = (value: string) =>
      changed(name === "Address" ? customState(value) : customState(address, value));
    act(() => {
      update(mine);
      update(latest);
    });
    await reply("dictation.configure");
    expect(input(name).value).toBe(latest);
    expect(input(name).readOnly).toBe(false);
    expect(button("Allow…").disabled).toBe(false);
    source.close();
  },
);

test("a refusal containing only controls still explains that withdrawal failed", async () => {
  const { user, source } = await selected();
  source.failNext("\u0000\n\t");
  await user.click(button("Withdraw"));
  expect(screen.getByText("Dictation failed.").closest('[role="alert"]')).toBeTruthy();
  expect(screen.getByText("Allowed")).toBeTruthy();
});

test("an accepted key is gone before the request and stays out of the page and storage", async () => {
  const state = sampleDictation();
  state.cloud!.provider = "openai";
  const { source, user, fake, changed, reply } = await desktopPage(state);
  const secret = "dummy-private-key-180";
  await user.click(button("Set key…"));
  const field = input("API key");
  const send = source.setKey;
  let cleared = false;
  source.setKey = (params) => {
    cleared = field.value === "";
    return send(params);
  };
  fireEvent.change(field, { target: { value: secret } });
  await user.click(button("Save"));
  expect(cleared).toBe(true);
  expect(fake.waiting()).toEqual(["dictation.setKey"]);
  expect(fake.requests[0]?.params).toStrictEqual({ provider: "openai", key: secret });
  const accepted = sampleDictation();
  accepted.cloud!.provider = "openai";
  accepted.cloud!.providers.find((entry) => entry.id === "openai")!.keySet = true;
  act(() => changed(accepted));
  await reply("dictation.setKey");
  expect(JSON.stringify(localStorage).includes(secret)).toBe(false);
  expect(screen.getByText("Key set")).toBeTruthy();
  expect(field.value).toBe("");
  await user.click(button("Set key…"));
  expect(input("API key").value).toBe("");
  await user.click(button("Cancel"));
  await user.click(
    screen.getByRole("switch", { name: "If the provider fails, use the local model" }),
  );
  expect(fake.waiting()).toEqual(["dictation.configure"]);
  for (const value of [
    document.body.innerHTML,
    JSON.stringify(localStorage),
    JSON.stringify(source.state()),
    JSON.stringify(fake.requests),
  ])
    expect(value.includes(secret)).toBe(false);
  source.close();
});

test("Cancel clears the key without sending it", async () => {
  const { source, user } = await selected();
  const setKey = vi.spyOn(source, "setKey");
  await user.click(button("Set key…"));
  const field = input("API key");
  fireEvent.change(field, { target: { value: "dummy-not-saved" } });
  await user.click(button("Cancel"));
  expect(field.value).toBe("");
  expect(setKey).not.toHaveBeenCalled();
  expect(screen.getByText("No key")).toBeTruthy();
});

test("Enter on Cancel never gives consent", async () => {
  const source = mock();
  const consent = vi.spyOn(source, "consent");
  const user = await open(source);
  await pick(user, "Groq");
  await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
  await user.keyboard("{Enter}");
  expect(consent).not.toHaveBeenCalled();
  checked(local);
});

test("two Allows in one turn give consent only once", async () => {
  const { user, fake, source, reply } = await desktopPage();
  await pick(user, "Groq");
  const allow = button("Allow");
  act(() => {
    allow.click();
    allow.click();
  });
  expect(fake.waiting()).toEqual(["dictation.consent"]);
  await reply("dictation.consent");
  expect(fake.waiting()).toEqual(["dictation.configure"]);
  source.close();
});

test("a provider change while away cancels the pending choice even when the provider changes back", async () => {
  const source = mock();
  const user = await open(source);
  const gate = deferred<Outcome<void>>();
  vi.spyOn(source, "consent").mockReturnValueOnce(gate.promise);
  const configure = vi.spyOn(source, "configure");
  await pick(user, "OpenAI");
  await user.click(button("Allow"));
  await user.click(button("General"));
  const cloud = sampleDictation().cloud!;
  act(() => {
    source.update({ cloud: { ...cloud, provider: "groq" } });
    source.update({ cloud });
  });
  await act(async () => gate.resolve(done()));
  expect(configure).not.toHaveBeenCalled();
  await user.click(button("Dictation"));
  checked(local);
  await pick(user, "Groq");
  expect(await dialog("Send dictation to Groq?")).toBeTruthy();
});
