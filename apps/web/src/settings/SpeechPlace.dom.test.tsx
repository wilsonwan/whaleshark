import { act, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { createMockDictationSource } from "../dictation/mock-source";
import { readSpeechChoices } from "../dictation/place";
import { createWorkspace } from "../machines/workspace";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { machinesConnected } from "../test/connections";

const build = "000000000001";
const vps = "000000000002";
const voice = (engines = true) => createMockDictationSource({ ticker: () => () => {}, engines });
const places = () => screen.getByRole("radiogroup", { name: "Run dictation on" });
const place = (name: RegExp) => within(places()).getByRole("radio", { name });
const heading = () => screen.getByRole("heading", { name: /^On .*, use$/ }).textContent;
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const line = (text: string) => expect(screen.getByText(text)).toBeTruthy();

async function open({ older = false } = {}) {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await machinesConnected(workspace.source, 2);
  const here = voice();
  const there = voice();
  workspace.tools.get("local")!.dictation = here;
  workspace.tools.get(build)!.dictation = there;
  workspace.tools.get(vps)!.dictation = voice(!older);
  act(() => openSettings("dictation"));
  await screen.findByRole("dialog", { name: "Dictation" });
  return { user, here, there };
}

test("the page asks where dictation runs, then how that connection does it, then the options", async () => {
  await open();
  const labels = within(places())
    .getAllByRole("radio")
    .map((radio) => radio.closest("label")!.textContent);
  expect(labels).toEqual([
    "workstationThis computerConnected",
    "build-linuxConnected",
    "vps-euConnected",
  ]);
  expect(place(/^workstation/).getAttribute("aria-checked")).toBe("true");
  expect(heading()).toBe("On workstation, use");
  expect(button("Local model").getAttribute("aria-pressed")).toBe("true");
  line("Sound goes to workstation and no further.");
  const titles = screen.getAllByRole("heading", { level: 3 }).map((title) => title.textContent);
  expect(titles).toEqual(["Run dictation on", "On workstation, use", "Models", "Options"]);
  const options = screen.getByRole("region", { name: "Options" });
  for (const name of ["Microphone", "Shortcut mode", "Word list", "Clean-up by model"])
    expect(within(options).getByText(name)).toBeTruthy();
  expect(screen.queryByText(/Applies to/)).toBeNull();
  expect(readSpeechChoices().machine).toBeNull();
});

test("with a single connection the page leaves out where dictation runs", async () => {
  renderApp({ dictation: voice() });
  act(() => openSettings("dictation"));
  await screen.findByRole("dialog", { name: "Dictation" });
  expect(screen.queryByRole("radiogroup", { name: "Run dictation on" })).toBeNull();
  expect(heading()).toBe("On this server, use");
});

test("a server too old to dictate for other connections is listed but cannot be chosen", async () => {
  const { user } = await open({ older: true });
  const old = place(/^vps-eu/);
  expect(old.closest("label")!.textContent).toContain("Needs a newer server");
  await user.click(old);
  expect(readSpeechChoices().machine).toBeNull();
});

test("the app remembers the chosen connection and, for each connection, local or cloud", async () => {
  const { user } = await open();
  await user.click(place(/^build-linux/));
  expect(readSpeechChoices().machine).toBe(build);
  expect(heading()).toBe("On build-linux, use");
  await user.click(button("Cloud"));
  line("Until OpenAI has a key and is allowed, the local model on build-linux is used.");
  expect(screen.queryByRole("region", { name: "Models" })).toBeNull();
  await user.click(place(/^workstation/));
  expect(heading()).toBe("On workstation, use");
  expect(button("Local model").getAttribute("aria-pressed")).toBe("true");
  await user.click(place(/^build-linux/));
  expect(button("Cloud").getAttribute("aria-pressed")).toBe("true");
  expect(readSpeechChoices()).toEqual({ machine: build, uses: { [build]: { cloud: true } } });
  await user.click(button("Local model"));
  line("Sound goes to build-linux and no further.");
  expect(screen.getByRole("region", { name: "Models" })).toBeTruthy();
});

test("choosing Cloud where no key is saved opens nothing, and the local model stays in use until a key and consent are given", async () => {
  const { user, here, there } = await open();
  await user.click(place(/^build-linux/));
  const setKey = vi.spyOn(there, "setKey");
  const consent = vi.spyOn(there, "consent");
  const configure = vi.spyOn(there, "configure");
  const elsewhere = vi.spyOn(here, "consent");
  await user.click(button("Cloud"));
  expect(screen.queryByRole("dialog", { name: /^(?!Dictation$)/ })).toBeNull();
  expect(document.activeElement).toBe(button("Cloud"));
  expect(screen.getByText("No key yet. Add a key to use OpenAI.")).toBeTruthy();
  expect(screen.getByText("Not allowed")).toBeTruthy();
  const local = "Until OpenAI has a key and is allowed, the local model on build-linux is used.";
  line(local);

  await user.click(button("Add key"));
  const keyDialog = await screen.findByRole("dialog", { name: "Add the OpenAI key" });
  await user.type(within(keyDialog).getByLabelText("API key"), "dummy");
  await user.click(button("Save"));
  expect(setKey).toHaveBeenCalledExactlyOnceWith({ provider: "openai", key: "dummy" });
  const ask = await screen.findByRole("dialog", { name: "Send dictation to OpenAI?" });
  expect(ask.textContent).toContain(
    "build-linux sends your recorded audio and the terms of your word list to OpenAI to be transcribed, with the key saved on build-linux.",
  );
  line(local);
  await user.click(button("Allow"));
  expect(consent).toHaveBeenCalledExactlyOnceWith({ provider: "openai", given: true });
  line("Sound goes to build-linux, and from there to OpenAI.");
  expect(elsewhere).not.toHaveBeenCalled();
  expect(configure).not.toHaveBeenCalled();
});

test("choosing Cloud where a key is saved shows it saved and opens nothing, and Allow asks for consent", async () => {
  const { user, there } = await open();
  await there.setKey({ provider: "groq", key: "dummy" });
  await user.click(place(/^build-linux/));
  await user.click(button("Cloud"));
  expect(screen.queryByRole("dialog", { name: "Send dictation to Groq?" })).toBeNull();
  expect(screen.getByRole("combobox", { name: "Provider" }).textContent).toBe("Groq");
  expect(screen.getByText("Key saved on build-linux")).toBeTruthy();
  expect(button("Replace key")).toBeTruthy();
  expect(button("Remove key")).toBeTruthy();
  await user.click(button("Allow…"));
  await screen.findByRole("dialog", { name: "Send dictation to Groq?" });
  await user.click(button("Cancel"));
  line("Until Groq has a key and is allowed, the local model on build-linux is used.");
  expect(screen.getByText("Not allowed")).toBeTruthy();
});
