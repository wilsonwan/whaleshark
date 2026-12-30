import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { Microphone } from "../dictation";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import { failed, ok } from "../sessions";
import { getOverlays } from "../shell";
import { createAgentSource, openSession } from "../test/agents";
import {
  createMockDictationSource,
  createWorkspace,
  renderApp,
  sampleDictation,
  showView,
} from "../test/app";
import { machinesConnected } from "../test/connections";
import { session } from "../test/sessions";

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function fakeDictation(options: Partial<Parameters<typeof createMockDictationSource>[0]> = {}) {
  const ticks = new Set<() => void>();
  const start = vi.fn<Microphone["start"]>(async () => async () => {});
  const initial = sampleDictation();
  const dictation = createMockDictationSource({
    initial: {
      ...initial,
      models: initial.models.map((model) => ({ ...model, download: { state: "absent" } })),
    },
    ticker: (tick) => {
      ticks.add(tick);
      return () => ticks.delete(tick);
    },
    microphone: { start, inputs: async () => [], watchInputs: () => () => {} },
    ...options,
  });
  const tick = (times = 1) =>
    act(async () => {
      for (let i = 0; i < times; i++) for (const run of ticks) run();
    });
  return { dictation, start, tick };
}

async function setup(options?: Parameters<typeof fakeDictation>[0]) {
  const fake = fakeDictation(options);
  const source = createAgentSource({ sessions: [session("a")], timelines: { a: [] } });
  renderApp({ source, dictation: fake.dictation });
  await openSession();
  return fake;
}

const sheet = () => within(screen.getByRole("dialog", { name: "Talk instead of typing" }));
const gone = () => expect(screen.queryByRole("dialog")).toBeNull();
const click = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
const choose = (name: RegExp) =>
  act(async () => {
    fireEvent.click(sheet().getByRole("radio", { name }));
  });
const names = () =>
  sheet()
    .getAllByRole("radio")
    .map((radio) => document.getElementById(radio.getAttribute("aria-labelledby")!)!.textContent);

describe("the first dictation", () => {
  test("a quick off and on cannot bring back a pending start", async () => {
    const { start, tick } = await setup();
    await click("Dictate");
    await click("Download and start");
    act(() => {
      writeSavedSetting("dictation.enabled", false);
      writeSavedSetting("dictation.enabled", true);
    });
    await tick(10);
    gone();
    expect(start).not.toHaveBeenCalled();
  });

  test("turning dictation off withdraws an automatic start even when re-enabled before download ends", async () => {
    const { start, tick } = await setup();
    await click("Dictate");
    await click("Download and start");
    await tick();
    act(() => writeSavedSetting("dictation.enabled", false));
    gone();
    expect(screen.queryByRole("button", { name: "Dictate" })).toBeNull();
    act(() => writeSavedSetting("dictation.enabled", true));
    await tick(9);
    expect(start).not.toHaveBeenCalled();
    await click("Dictate");
    expect(start).toHaveBeenCalledOnce();
  });

  test("one press gets the model that suits the person, shows how far it is and starts by itself", async () => {
    const { dictation, start, tick } = await setup({ recommended: "parakeet-tdt-v3" });
    const recommend = vi.spyOn(dictation, "recommend");
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR", "not a tag", "en"]);
    await click("Dictate");
    expect(recommend).toHaveBeenCalledExactlyOnceWith(["fr-FR", "en"]);
    expect(names()).toEqual(["Parakeet TDT 0.6B v3 (25 languages)", "A cloud service"]);
    expect(sheet().getByText("Recommended · 740 MB · 25 languages")).toBeTruthy();

    await click("Download and start");
    expect(dictation.state()).toMatchObject({ state: { model: "parakeet-tdt-v3" } });
    await tick(4);
    expect(sheet().getByRole("progressbar").getAttribute("aria-valuenow")).toBe("40");
    expect(sheet().getByText("40% of 740 MB")).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
    await tick(6);
    gone();
    expect(start).toHaveBeenCalledOnce();
  });

  test("a closed sheet lets the download go on and leaves the microphone off; the next press shows it", async () => {
    const { start, tick } = await setup();
    await click("Dictate");
    await click("Download and start");
    await tick(2);
    await click("Close");
    gone();
    await tick();
    await click("Dictate");
    expect(sheet().getByText("30% of 528 MB")).toBeTruthy();
    await click("Close");
    await tick(7);
    expect(start).not.toHaveBeenCalled();
    await click("Dictate");
    expect(start).toHaveBeenCalledOnce();
  });

  test("a cancel that fails says so and the download goes on; one that works offers it again", async () => {
    const { dictation, start, tick } = await setup();
    await click("Dictate");
    await click("Download and start");
    vi.spyOn(dictation, "cancelDownload").mockResolvedValueOnce(failed("Could not cancel"));
    await click("Cancel");
    expect(sheet().getByRole("alert").textContent).toBe("Could not cancel");
    await tick();
    expect(sheet().getByText("10% of 528 MB")).toBeTruthy();
    await click("Cancel");
    expect(sheet().queryByRole("progressbar")).toBeNull();
    expect(sheet().getByRole("button", { name: "Download and start" })).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
  });

  test("a download that fails says why and can be started again", async () => {
    const { dictation, start, tick } = await setup();
    await click("Dictate");
    await click("Download and start");
    const models = sampleDictation().models.map((model, index) => ({
      ...model,
      download:
        index === 0
          ? { state: "failed" as const, code: "io", message: "The disk is full" }
          : { state: "absent" as const },
    }));
    act(() => dictation.update({ models }));
    expect(sheet().getByRole("alert").textContent).toBe("The disk is full");
    await click("Download and start");
    await tick(10);
    gone();
    expect(start).toHaveBeenCalledOnce();
  });

  test("a cloud service takes a key and the consent in one step, and starts at once", async () => {
    const { dictation, start } = await setup();
    const setKey = vi.spyOn(dictation, "setKey");
    const consent = vi.spyOn(dictation, "consent");
    const download = vi.spyOn(dictation, "download");
    await click("Dictate");
    expect(screen.queryByText(/It happens on/)).not.toBeNull();
    await choose(/^A cloud service$/);
    expect(screen.queryByText(/It happens on/)).toBeNull();
    expect(sheet().getByText(/sends your recorded audio/).textContent).toContain("OpenAI");
    await click("Allow and start");
    expect(setKey).not.toHaveBeenCalled();
    expect(consent).not.toHaveBeenCalled();
    expect(sheet().getByRole("alert").textContent).toContain("1,024 plain characters");
    fireEvent.change(sheet().getByLabelText("API key"), { target: { value: " dummy " } });
    await click("Allow and start");
    gone();
    expect(setKey).toHaveBeenCalledExactlyOnceWith({ provider: "openai", key: "dummy" });
    expect(consent).toHaveBeenCalledExactlyOnceWith({ provider: "openai", given: true });
    expect(download).not.toHaveBeenCalled();
    expect(readSavedSetting("dictation.with")).toBe("cloud");
    expect(readSavedSetting("dictation.service")).toBe("openai");
    expect(start).toHaveBeenCalledOnce();
  });

  test("the cloud service comes first where no model runs well, and is absent on a server without one", async () => {
    const { dictation } = await setup({ recommended: null });
    await click("Dictate");
    expect(names()).toEqual(["A cloud service", "Cohere Transcribe 2 Nano"]);
    expect(sheet().getByRole("button", { name: "Allow and start" })).toBeTruthy();
    await click("Close");
    act(() => dictation.update({ cloud: undefined }));
    await click("Dictate");
    expect(sheet().queryByRole("radio")).toBeNull();
    expect(sheet().getByText("528 MB · 14 languages")).toBeTruthy();
    expect(sheet().getByRole("button", { name: "Download and start" })).toBeTruthy();
  });

  test("another local model is chosen on the Dictation page", async () => {
    await setup();
    await click("Dictate");
    await click("Choose another local speech model");
    expect(getOverlays()).toMatchObject({ settings: "dictation", firstTalk: null });
  });
});

describe("the first voice conversation", () => {
  async function setupConversation(options?: Parameters<typeof fakeDictation>[0]) {
    writeSavedSetting("readAloud.with", "model");
    const workspace = createWorkspace({});
    const fake = fakeDictation(options);
    renderApp({ workspace });
    await machinesConnected(workspace.source, 2);
    act(() => showView({ kind: "usage" }));
    const tools = workspace.tools.get("local")!;
    tools.dictation = fake.dictation;
    await act(async () => {
      await tools.readAloud.deleteModel();
    });
    act(() => showView({ kind: "new" }));
    await screen.findByRole("button", { name: "Voice conversation" });
    return { ...fake, readAloud: tools.readAloud };
  }
  const conversing = () => screen.findByRole("region", { name: "Voice conversation" });

  test("the speech model and the voice come in the same step", async () => {
    const { readAloud, tick } = await setupConversation();
    const voice = vi.spyOn(readAloud, "download");
    await click("Voice conversation");
    const talk = within(screen.getByRole("dialog", { name: "Talk with the agent" }));
    expect(talk.getByText("The voice that reads the answers comes too: 103 MB.")).toBeTruthy();
    await click("Download and start");
    expect(voice).toHaveBeenCalledOnce();
    expect(talk.getByText(/% of 631 MB$/)).toBeTruthy();
    await tick(10);
    gone();
    expect(await conversing()).toBeTruthy();
  });

  test("the same sheet gets a voice that alone is missing", async () => {
    const { readAloud } = await setupConversation({ initial: sampleDictation() });
    vi.spyOn(readAloud, "cancelDownload").mockResolvedValue(ok(undefined));
    await click("Voice conversation");
    const talk = within(screen.getByRole("dialog", { name: "Talk with the agent" }));
    expect(talk.getByText("Kokoro 82M · 103 MB")).toBeTruthy();
    expect(talk.queryByRole("radio")).toBeNull();
    expect(talk.queryByRole("button", { name: "Choose another local speech model" })).toBeNull();
    await click("Download and start");
    gone();
    await waitFor(async () => expect(await conversing()).toBeTruthy());
  });
});
