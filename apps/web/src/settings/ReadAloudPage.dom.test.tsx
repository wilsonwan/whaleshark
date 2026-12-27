import type { KeySharing } from "@whaleshark/protocol";
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import type { ReadAloudSource } from "../read-aloud";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import { failed } from "../sessions";
import { machinesConnected } from "../test/connections";
import { createWorkspace, openSettings, renderApp } from "../test/app";

beforeEach(() => localStorage.clear());

function shareGroqKey(source: ReadAloudSource, keySharing: KeySharing) {
  const now = source.status();
  if (now.status !== "available" || !now.state.cloud) throw new Error("No cloud services");
  const { cloud } = now.state;
  const services = cloud.services.map((entry) =>
    entry.id === "groq" ? { ...entry, keySet: true, keySharing } : entry,
  );
  const shared = { ...now, state: { ...now.state, cloud: { ...cloud, services } } };
  source.status = () => shared;
}

async function openPage(groqKey?: KeySharing) {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  act(() => openSettings("read-aloud"));
  const page = await screen.findByRole("group", { name: "Read aloud" });
  await within(page).findByText("Kokoro 82M · 103 MB · Apache-2.0");
  const source = workspace.tools.get("local")!.readAloud;
  if (groqKey) shareGroqKey(source, groqKey);
  const box = (name: string) => within(page).getByRole("combobox", { name });
  const choose = async (name: string, option: string | RegExp) => {
    await user.click(box(name));
    await user.click(await screen.findByRole("option", { name: option }));
  };
  const press = (name: string) => user.click(within(page).getByRole("button", { name }));
  return { workspace, source, user, page, box, choose, press };
}

test("a cloud service is chosen, with its model and voice, and the page says where text goes", async () => {
  const { page, box, choose, press } = await openPage();
  expect(within(page).getByText("Text goes to workstation and no further.")).toBeTruthy();
  await press("A cloud service");
  await waitFor(() => expect(box("Service").textContent).toContain("ElevenLabs"));
  expect(
    within(page).getByText(
      "Text goes to workstation, and from there to ElevenLabs, which may cost money.",
    ),
  ).toBeTruthy();
  await waitFor(() => expect(box("Voice").textContent).toContain("George"));
  await choose("Voice", /Sarah/);
  expect(readSavedSetting("readAloud.elevenlabsVoice")).toBe("sarah");
  await choose("Model", "Eleven Multilingual v2");
  expect(readSavedSetting("readAloud.elevenlabsModel")).toBe("eleven_multilingual_v2");
  await waitFor(() => expect(readSavedSetting("readAloud.elevenlabsVoice")).toBe("george"));
  await press("A model on a computer");
  expect(await within(page).findByText("Kokoro 82M · 103 MB · Apache-2.0")).toBeTruthy();
  expect(box("Voice").textContent).toContain("Heart");
});

test("a key is asked for and then consent, and only then the lists are read", async () => {
  const { page, box, choose, press, source, user } = await openPage();
  const voices = vi.spyOn(source, "cloudVoices");
  await press("A cloud service");
  await choose("Service", "Groq");
  expect(
    within(page).getByText(
      "Groq has no key on workstation yet. Until it has one, nothing is read aloud.",
    ),
  ).toBeTruthy();
  await press("Set it up");
  expect(document.activeElement?.textContent).toBe("Add key");
  expect(within(page).queryByRole("combobox", { name: "Voice" })).toBeNull();
  expect(
    within(page).getByRole<HTMLButtonElement>("button", { name: "Play a sample" }).disabled,
  ).toBe(true);
  voices.mockClear();
  await press("Add key");
  const asked = await screen.findByRole("dialog", { name: "Add the Groq key" });
  await user.type(within(asked).getByLabelText("API key"), "example{Enter}");
  const consent = await screen.findByRole("dialog", { name: "Send answers to Groq?" });
  expect(consent.textContent).toContain("sends the text of the answer to Groq");
  expect(consent.textContent).toContain("it may charge you for it");
  expect(voices).not.toHaveBeenCalled();
  await user.click(within(consent).getByRole("button", { name: "Allow" }));
  await waitFor(() => expect(box("Voice").textContent).toContain("Hannah"));
  expect(voices).toHaveBeenCalled();
  await press("Withdraw");
  await waitFor(() => expect(within(page).queryByRole("combobox", { name: "Voice" })).toBeNull());
});

test("dictation's key is used with nothing to press, and a separate one can be added", async () => {
  const { page, choose, press, source, user } = await openPage("borrowed");
  const setKey = vi.spyOn(source, "setKey");
  await press("A cloud service");
  await choose("Service", "Groq");
  expect(within(page).getByText("Uses the key from dictation")).toBeTruthy();
  expect(within(page).getByText("Not allowed")).toBeTruthy();
  expect(
    within(page).getByText(
      "You have not allowed sending answers to Groq yet. Until you do, nothing is read aloud.",
    ),
  ).toBeTruthy();
  expect(within(page).queryByRole("button", { name: "Remove key" })).toBeNull();
  await press("Add separate key");
  const asked = await screen.findByRole("dialog", { name: "Add the Groq key" });
  await user.type(within(asked).getByLabelText("API key"), "example{Enter}");
  expect(setKey).toHaveBeenCalledWith({ service: "groq", key: "example" });
  expect(await screen.findByRole("dialog", { name: "Send answers to Groq?" })).toBeTruthy();
});

test.each([
  [
    "lent",
    "Key saved on workstation. Dictation uses it too.",
    "Dictation uses this key too. Without it, neither can use Groq on workstation.",
  ],
  ["separate", "Key saved on workstation", "The key from dictation is used from then on."],
] as const)("removing a %s key says first what dictation has to do with it", async (...row) => {
  const [sharing, line, warning] = row;
  const { page, choose, press, source, user } = await openPage(sharing);
  const removeKey = vi.spyOn(source, "removeKey");
  await press("A cloud service");
  await choose("Service", "Groq");
  expect(within(page).getByText(line)).toBeTruthy();
  await press("Remove key");
  const asked = await screen.findByRole("dialog", {
    name: "Remove the Groq key from workstation?",
  });
  expect(within(asked).getByText(warning)).toBeTruthy();
  expect(removeKey).not.toHaveBeenCalled();
  await user.click(within(asked).getByRole("button", { name: "Remove" }));
  expect(removeKey).toHaveBeenCalledWith({ service: "groq" });
});

test("an own address is typed, and its model and voice too", async () => {
  const { page, choose, press, source, user } = await openPage();
  const text = (name: string) => within(page).getByRole<HTMLInputElement>("textbox", { name });
  await press("A cloud service");
  await choose("Service", "Custom (OpenAI-compatible)");
  expect(within(page).getByRole<HTMLButtonElement>("button", { name: "Allow…" }).disabled).toBe(
    true,
  );
  await user.type(text("Address"), "https://speech.example/v1");
  await user.tab();
  await act(() => source.setKey({ service: "custom", key: "example" }));
  await user.click(await within(page).findByRole("button", { name: "Allow…" }));
  const consent = await screen.findByRole("dialog", { name: "Send answers to Custom?" });
  expect(within(consent).getByText("https://speech.example/v1")).toBeTruthy();
  await user.click(within(consent).getByRole("button", { name: "Allow" }));
  await user.type(await within(page).findByRole("textbox", { name: "Model" }), "not a model");
  await user.tab();
  expect(within(page).getByText(/Use up to 200 letters/)).toBeTruthy();
  await user.clear(text("Model"));
  await user.type(text("Model"), "kokoro");
  await user.tab();
  expect(readSavedSetting("readAloud.customModel")).toBe("kokoro");
  await user.type(text("Voice"), "af_sky");
  await user.tab();
  expect(readSavedSetting("readAloud.customVoice")).toBe("af_sky");
});

test("a list that cannot be read says why, and a name can be typed instead", async () => {
  const { page, press, source, user } = await openPage();
  const voices = vi
    .spyOn(source, "cloudVoices")
    .mockResolvedValue(failed("ElevenLabs refused the request"));
  await press("A cloud service");
  expect(await within(page).findByText("ElevenLabs refused the request")).toBeTruthy();
  const voice = within(page).getByRole("textbox", { name: "Voice" });
  await user.clear(voice);
  await user.type(voice, "abc");
  await user.tab();
  expect(readSavedSetting("readAloud.elevenlabsVoice")).toBe("abc");
  voices.mockRestore();
  await press("Try again");
  expect(await within(page).findByRole("combobox", { name: "Voice" })).toBeTruthy();
});

test("a sample that fails says why", async () => {
  vi.stubGlobal(
    "AudioContext",
    class {
      currentTime = 0;
      close = () => Promise.resolve();
    },
  );
  const { page, press, source } = await openPage();
  vi.spyOn(source, "start").mockResolvedValue(failed("xAI failed: Overloaded"));
  await press("Play a sample");
  expect(await within(page).findByText("xAI failed: Overloaded")).toBeTruthy();
  vi.unstubAllGlobals();
});

test("a missing reading computer offers the one ready voice without choosing it", async () => {
  writeSavedSetting("readAloud.with", "cloud");
  writeSavedSetting("readAloud.cloudComputer", "elsewhere");
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await machinesConnected(workspace.source, 2);
  await workspace.tools
    .get("000000000001")!
    .readAloud.consent({ service: "elevenlabs", given: false });
  act(() => openSettings("read-aloud"));
  const page = within(await screen.findByRole("group", { name: "Read aloud" }));
  expect(
    page.getByText(
      "The chosen computer is not connected. It holds the key for the speech service.",
    ),
  ).toBeTruthy();
  expect(readSavedSetting("readAloud.cloudComputer")).toBe("elsewhere");
  await user.click(page.getByRole("button", { name: "Use workstation" }));
  expect(await page.findByText(/Text goes to workstation/)).toBeTruthy();
});
