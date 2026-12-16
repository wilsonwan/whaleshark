import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { CloudProvider } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { createMockDictationSource, sampleDictation } from "../dictation/mock-source";
import { chooseSpeechUse } from "../dictation/place";
import { createDictationServerSource } from "../dictation/server-source";
import type { DictationSource } from "../dictation/source";
import { failed, type Outcome } from "../sessions/project-actions";
import { createServerSource } from "../sessions/server-source";
import { openSettings } from "../shell/overlays";
import { deferred, done } from "../test/agents";
import { renderApp } from "../test/app";
import { connectedState, fakeServer } from "../test/server";

const custom = "Custom (OpenAI-compatible)";
const address = "https://example.test/v1";
const viewed = () => screen.getByRole("combobox", { name: "Provider" });
async function view(user: ReturnType<typeof renderApp>["user"], name: string) {
  await user.click(viewed());
  await user.click(await screen.findByRole("option", { name }));
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const input = (name: string) =>
  screen.getByLabelText<HTMLInputElement>(name, { selector: "input" });
const blocked = (name: string) => {
  const found = button(name);
  return found.disabled || found.getAttribute("aria-disabled") === "true";
};
const dialog = (name: string) => screen.findByRole("dialog", { name });
const edit = (name: string, value: string) => {
  const field = input(name);
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
};
const mock = () => createMockDictationSource({ ticker: () => () => {} });
async function open(dictation: DictationSource) {
  chooseSpeechUse("local", { cloud: true });
  const { user } = renderApp({ dictation });
  act(() => openSettings("dictation"));
  await dialog("Dictation");
  return user;
}
async function shown(provider: CloudProvider = "openai", consented = provider !== "custom") {
  const source = mock();
  if (consented) await source.consent({ provider, given: true });
  const user = await open(source);
  await view(user, provider === "custom" ? custom : providerName[provider]);
  return { source, user };
}
const providerName: Record<CloudProvider, string> = {
  openai: "OpenAI",
  xai: "xAI",
  groq: "Groq",
  openrouter: "OpenRouter",
  custom: "Custom",
};

test.each([
  ["OpenAI", "openai"],
  ["xAI", "xai"],
  ["Groq", "groq"],
  ["OpenRouter", "openrouter"],
] as const)(
  "allowing %s asks once, names the connection that holds the key and changes no server setting",
  async (name, provider) => {
    const source = mock();
    const original = source.consent;
    const configure = vi.spyOn(source, "configure");
    const consent = vi.spyOn(source, "consent");
    const user = await open(source);
    await view(user, name);
    expect(screen.getByText("Not allowed")).toBeTruthy();
    await user.click(button("Allow…"));
    const title = `Send dictation to ${name}?`;
    const popup = await dialog(title);
    expect(popup.textContent).toContain(
      `When you dictate with ${name}, this server sends your recorded audio and the terms of your word list to ${name} to be transcribed, with the key saved on this server.`,
    );
    expect(popup.textContent).toContain("Silence is removed first.");
    expect(popup.textContent).toContain("No audio or word list is sent until you dictate.");
    await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
    await user.tab();
    expect(document.activeElement).toBe(button("Allow"));
    await user.tab();
    await waitFor(() => expect(popup.contains(document.activeElement)).toBe(true));
    await user.click(button("Cancel"));
    expect(consent).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(button("Allow…")));
    await user.keyboard("{Enter}");
    await dialog(title);
    const gate = deferred<Outcome<void>>();
    consent.mockImplementationOnce(async (params) => {
      await gate.promise;
      return original(params);
    });
    await user.click(button("Allow"));
    expect(consent).toHaveBeenCalledExactlyOnceWith({ provider, given: true });
    expect(blocked("Allow…")).toBe(true);
    await act(async () => gate.resolve(done()));
    expect(screen.getByText("Allowed")).toBeTruthy();
    expect(configure).not.toHaveBeenCalled();
  },
);

test("Escape and Enter on Cancel never give consent", async () => {
  const source = mock();
  const consent = vi.spyOn(source, "consent");
  const user = await open(source);
  await view(user, "Groq");
  await user.click(button("Allow…"));
  await dialog("Send dictation to Groq?");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(button("Allow…")));
  await user.keyboard("{Enter}");
  await dialog("Send dictation to Groq?");
  await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
  await user.keyboard("{Enter}");
  expect(consent).not.toHaveBeenCalled();
  expect(screen.getByText("Not allowed")).toBeTruthy();
});

test("the provider shown first is the one with a key", async () => {
  const source = mock();
  await source.setKey({ provider: "xai", key: "dummy" });
  await open(source);
  expect(viewed().textContent).toBe("xAI");
  expect(screen.getByText("Key saved on this server")).toBeTruthy();
});

test("the cloud group is absent on an older machine", async () => {
  const source = mock();
  source.update({ cloud: undefined });
  await open(source);
  expect(screen.queryByRole("combobox", { name: "Provider" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Cloud" })).toBeNull();
  expect(screen.getByText("Sound goes to this server and no further.")).toBeTruthy();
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
  const { source, user } = await shown();
  const setKey = vi.spyOn(source, "setKey");
  const removeKey = vi.spyOn(source, "removeKey");
  const secret = "d".repeat(1024);
  expect(screen.getByText(/^No key yet\./)).toBeTruthy();
  await user.click(button("Add key"));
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
  await user.click(button("Add key"));
  const next = input("API key");
  fireEvent.change(next, { target: { value: "x" } });
  await user.click(button("Save"));
  expect(next.value).toBe("");
  expect(screen.getByText(/^Key saved on /)).toBeTruthy();
  await view(user, "Groq");
  expect(screen.getByText(/^No key yet\./)).toBeTruthy();
  await view(user, "OpenAI");
  expect(screen.getByText(/^Key saved on /)).toBeTruthy();
  await user.click(button("Remove key"));
  await dialog("Remove the OpenAI key from this server?");
  await user.keyboard("{Escape}");
  expect(removeKey).not.toHaveBeenCalled();
  await user.click(button("Remove key"));
  await user.click(button("Remove"));
  expect(removeKey).toHaveBeenCalledExactlyOnceWith({ provider: "openai" });
  expect(screen.getByText(/^No key yet\./)).toBeTruthy();
  expect(screen.getByText("Allowed")).toBeTruthy();
  expect(setKey).toHaveBeenCalledTimes(2);
});

test("Escape and Cancel discard the password without sending it", async () => {
  const { source, user } = await shown();
  const setKey = vi.spyOn(source, "setKey");
  for (const action of ["escape", "cancel"]) {
    await user.click(button("Add key"));
    const field = input("API key");
    fireEvent.change(field, { target: { value: "dummy-password" } });
    if (action === "escape") await user.keyboard("{Escape}");
    else await user.click(button("Cancel"));
    await waitFor(() => expect(document.activeElement).toBe(button("Add key")));
    expect(field.value).toBe("");
    expect(screen.queryByLabelText("API key")).toBeNull();
  }
  expect(setKey).not.toHaveBeenCalled();
  expect(screen.getByText(/^No key yet\./)).toBeTruthy();
});

test("model saves on blur, keeps refused text and sends only this provider", async () => {
  const { source, user } = await shown("groq");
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
});

test("Custom waits for both successful replies and matching values before it can be allowed", async () => {
  const source = mock();
  const save = source.configure;
  const configure = vi.spyOn(source, "configure");
  const consent = vi.spyOn(source, "consent");
  const user = await open(source);
  await view(user, custom);
  expect(input("Model").value).toBe("");
  expect(input("Address").value).toBe("");
  expect(screen.getByText(/audio\/transcriptions/)).toBeTruthy();
  expect(blocked("Allow…")).toBe(true);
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
  expect(blocked("Allow…")).toBe(true);
  await act(async () => gate.resolve(done()));
  expect(blocked("Allow…")).toBe(true);
  await act(async () => {
    await save({ customAddress: address });
  });
  expect(blocked("Allow…")).toBe(false);
  await user.click(button("Allow…"));
  const popup = await dialog("Send dictation to Custom?");
  expect(within(popup).getByText(address)).toBeTruthy();
  expect(popup.textContent).not.toContain("saved Custom key");
  await user.click(button("Allow"));
  expect(consent).toHaveBeenCalledExactlyOnceWith({ provider: "custom", given: true, address });
  expect(screen.getByText("Allowed")).toBeTruthy();
});

test("changing the Custom address needs fresh consent and names the address the key goes to", async () => {
  const { source, user } = await shown("custom");
  const consent = vi.spyOn(source, "consent");
  await act(async () => {
    await source.setKey({ provider: "custom", key: "dummy" });
  });
  await act(async () => edit("Model", "a"));
  await act(async () => edit("Address", address));
  await user.click(button("Allow…"));
  expect((await dialog("Send dictation to Custom?")).textContent).toContain(
    "The saved Custom key will be sent to this address when dictating.",
  );
  await user.click(button("Allow"));
  expect(screen.getByText("Allowed")).toBeTruthy();
  const next = address + "🐳".repeat(2048 - address.length);
  await act(async () => edit("Address", next));
  expect(screen.getByText("Not allowed")).toBeTruthy();
  await user.click(button("Allow…"));
  expect(within(await dialog("Send dictation to Custom?")).getByText(next)).toBeTruthy();
  await act(async () => {
    await source.configure({ customAddress: address + "/elsewhere" });
  });
  expect(screen.queryByRole("dialog", { name: "Send dictation to Custom?" })).toBeTruthy();
  await user.click(button("Allow"));
  expect(consent.mock.calls).toEqual([
    [{ provider: "custom", given: true, address }],
    [{ provider: "custom", given: true, address: next }],
  ]);
  expect(screen.getByText("Consent must name the current custom address.")).toBeTruthy();
  expect(input("Address").value).toBe(address + "/elsewhere");
  expect(screen.getByText("Not allowed")).toBeTruthy();
});

test("Custom cannot be allowed during an address save or after its refusal", async () => {
  const { source } = await shown("custom");
  await act(async () => {
    await source.configure({ customAddress: address, cloudModels: { custom: "model" } });
  });
  expect(blocked("Allow…")).toBe(false);
  const gate = deferred<Outcome<void>>();
  const configure = vi.spyOn(source, "configure").mockReturnValueOnce(gate.promise);
  edit("Address", address + "/next");
  fireEvent.blur(input("Address"));
  expect(configure).toHaveBeenCalledOnce();
  expect(blocked("Allow…")).toBe(true);
  await act(async () => gate.resolve(failed("Refused.")));
  expect(blocked("Allow…")).toBe(true);
  expect(screen.getByText("Refused.")).toBeTruthy();
});

test("a refused consent shows why and leaves the provider not allowed", async () => {
  const source = mock();
  const user = await open(source);
  await view(user, "xAI");
  source.failNext("Refused.");
  await user.click(button("Allow…"));
  await user.click(button("Allow"));
  expect(screen.getByText("Refused.")).toBeTruthy();
  expect(screen.getByText("Not allowed")).toBeTruthy();
  await view(user, "Groq");
  expect(screen.queryByText("Refused.")).toBeNull();
});

test.each(["accepted", "refused", "controls"])(
  "withdrawal sends consent alone and shows a %s reply",
  async (reply) => {
    const { source, user } = await shown();
    const consent = vi.spyOn(source, "consent");
    const configure = vi.spyOn(source, "configure");
    if (reply === "refused") source.failNext("Cannot withdraw.");
    if (reply === "controls") source.failNext("\u0000\n\t");
    await user.click(button("Withdraw"));
    expect(consent).toHaveBeenCalledExactlyOnceWith({ provider: "openai", given: false });
    expect(configure).not.toHaveBeenCalled();
    if (reply === "accepted") expect(screen.getByText("Not allowed")).toBeTruthy();
    else {
      expect(screen.getByText("Allowed")).toBeTruthy();
      const message = reply === "refused" ? "Cannot withdraw." : "Dictation failed.";
      expect(screen.getByText(message).closest('[role="alert"]')).toBeTruthy();
    }
  },
);

test("withdrawal during a recording with that provider ends the recording", async () => {
  const { source, user } = await shown();
  const listener = vi.fn();
  await act(async () => {
    await source.setKey({ provider: "openai", key: "dummy" });
    await source.begin(listener, { engine: "openai" });
  });
  await user.click(button("Withdraw"));
  expect(listener).toHaveBeenCalledExactlyOnceWith({
    name: "dictation.ended",
    data: { dictation: "sample-1", reason: "cancelled", message: null },
  });
  expect(source.state()).toMatchObject({ state: { dictating: false } });
});

test("the user can tab from the model to the key buttons and withdrawal and see a refused removal", async () => {
  const { source, user } = await shown();
  act(() => input("Model").focus());
  await user.tab();
  expect(document.activeElement).toBe(button("Add key"));
  await user.keyboard("{Enter}");
  await waitFor(() => expect(document.activeElement).toBe(input("API key")));
  await user.keyboard("dummy{Enter}");
  await waitFor(() => expect(document.activeElement).toBe(button("Replace key")));
  await user.tab();
  expect(document.activeElement).toBe(button("Remove key"));
  source.failNext("dummy");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
  await user.tab();
  await user.keyboard("{Enter}");
  expect(screen.getByText("Could not remove the key.")).toBeTruthy();
  expect(screen.getByText(/^Key saved on /)).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(button("Remove key")));
  await user.tab();
  expect(document.activeElement).toBe(button("Withdraw"));
});

test("another client can change the provider list", async () => {
  const { source, user } = await shown();
  const cloud = sampleDictation().cloud!;
  const providers = cloud.providers.filter((entry) => entry.id === "groq");
  act(() => source.update({ cloud: { ...cloud, providers } }));
  await user.click(viewed());
  expect(await screen.findByRole("option", { name: "Groq" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: "OpenAI" })).toBeNull();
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
  cloud.customAddress = customAddress;
  const entry = cloud.providers.find((item) => item.id === "custom")!;
  entry.model = model;
  entry.keySet = true;
  return state;
}

test.each(["editing", "saving"])(
  "a machine switch while %s a key discards it even if the connection number is reused",
  async (step) => {
    const first = connectedState(1, "0", ["dictation"], "one");
    const fake = fakeServer(first);
    const source = createDictationServerSource(fake.server);
    const user = await open(source);
    const subscribe = async () =>
      act(async () =>
        fake.replyTo("dictation.subscribe", {
          outcome: "result",
          connection: 1,
          result: sampleDictation(),
        }),
      );
    await subscribe();
    await user.click(button("Add key"));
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
    expect(screen.getByText(/^No key yet\./)).toBeTruthy();
    expect(fake.waiting()).toEqual([]);
    expect(document.body.innerHTML.includes(key)).toBe(false);
    expect(JSON.stringify(localStorage).includes(key)).toBe(false);
    source.close();
  },
);

test("a late Allow after a disconnect changes nothing on the next connection", async () => {
  const { fake, user, source } = await desktopPage();
  await user.click(button("Allow…"));
  await user.click(button("Allow"));
  expect(fake.waiting()).toEqual(["dictation.consent"]);
  act(() => fake.setState(connectedState(2, "0", ["dictation"])));
  await act(async () =>
    fake.replyTo("dictation.subscribe", {
      outcome: "result",
      connection: 2,
      result: sampleDictation(),
    }),
  );
  await act(async () =>
    fake.replyTo("dictation.consent", { outcome: "result", connection: 1, result: {} }),
  );
  expect(fake.waiting()).toEqual([]);
  expect(screen.getByText("Not allowed")).toBeTruthy();
  expect(blocked("Allow…")).toBe(false);
  source.close();
});

test("remote prompts identify the connection while the directory is pending", async () => {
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
  state.cloud!.providers.find((entry) => entry.id === "groq")!.keySet = true;
  await act(async () =>
    fake.replyTo("dictation.subscribe", { outcome: "result", connection: 1, result: state }),
  );
  act(() => openSettings("dictation"));
  await dialog("Dictation");
  await user.click(button("Cloud"));
  expect(screen.queryByRole("dialog", { name: "Send dictation to Groq?" })).toBeNull();
  await user.click(button("Allow…"));
  expect((await dialog("Send dictation to Groq?")).textContent).toContain(
    "machine-beta sends your recorded audio and the terms of your word list to Groq to be transcribed, with the key saved on machine-beta.",
  );
  await user.click(button("Cancel"));
  expect(viewed().textContent).toBe("Groq");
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
    if (!given) state.cloud!.providers.find((entry) => entry.id === "openai")!.consented = true;
    const { fake, user, reply, source } = await desktopPage(state);
    if (given) await user.click(button("Allow…"));
    await user.click(button(given ? "Allow" : "Withdraw"));
    expect(fake.requests[0]?.params).toStrictEqual({ provider: "openai", given });
    await user.click(button("General"));
    await dialog("General");
    await reply("dictation.consent");
    expect(fake.waiting()).toEqual([]);
    source.close();
  },
);

test("reopening Dictation while Allow is pending still prevents duplicates and shows a refusal", async () => {
  const source = mock();
  const user = await open(source);
  const gate = deferred<Outcome<void>>();
  const consent = vi.spyOn(source, "consent").mockReturnValueOnce(gate.promise);
  await view(user, "Groq");
  await user.click(button("Allow…"));
  await user.click(button("Allow"));
  await user.click(button("General"));
  await user.click(button("Dictation"));
  await view(user, "Groq");
  expect(blocked("Allow…")).toBe(true);
  await act(async () => gate.resolve(failed("Consent refused.")));
  expect(consent).toHaveBeenCalledOnce();
  expect(screen.getByText("Consent refused.")).toBeTruthy();
  expect(blocked("Allow…")).toBe(false);
});

test.each(["Address", "Model"])(
  "an overtaken %s save displays the newest confirmed value and unlocks",
  async (name) => {
    const { source, user, changed, reply } = await desktopPage(customState());
    expect(viewed().textContent).toBe(custom);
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
    expect(blocked("Allow…")).toBe(false);
    await user.click(button("Allow…"));
    source.close();
  },
);

test("a matching Custom state does not replace a successful save reply", async () => {
  const { source, changed, reply } = await desktopPage(customState());
  edit("Address", address + "/next");
  act(() => changed(customState(address + "/next")));
  expect(blocked("Allow…")).toBe(true);
  await reply("dictation.configure");
  expect(blocked("Allow…")).toBe(false);
  source.close();
});

test("an accepted key is gone before the request and stays out of the page and storage", async () => {
  const { source, user, fake, changed, reply } = await desktopPage();
  const secret = "dummy-private-key-180";
  await user.click(button("Add key"));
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
  accepted.cloud!.providers.find((entry) => entry.id === "openai")!.keySet = true;
  act(() => changed(accepted));
  await reply("dictation.setKey");
  expect(screen.getByText(/^Key saved on /)).toBeTruthy();
  expect(field.value).toBe("");
  await user.click(
    within(await dialog("Send dictation to OpenAI?")).getByRole("button", { name: "Cancel" }),
  );
  await user.click(button("Replace key"));
  expect(input("API key").value).toBe("");
  await user.click(button("Cancel"));
  for (const value of [
    document.body.innerHTML,
    JSON.stringify(localStorage),
    JSON.stringify(source.state()),
    JSON.stringify(fake.requests),
  ])
    expect(value.includes(secret)).toBe(false);
  source.close();
});

test("two Allows in one turn give consent only once", async () => {
  const { user, fake, source, reply } = await desktopPage();
  await user.click(button("Allow…"));
  const allow = button("Allow");
  act(() => {
    allow.click();
    allow.click();
  });
  expect(fake.waiting()).toEqual(["dictation.consent"]);
  await reply("dictation.consent");
  expect(fake.waiting()).toEqual([]);
  source.close();
});
