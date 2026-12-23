import { type ReadAloudState } from "@whaleshark/protocol";
import { beforeEach, expect, test } from "vite-plus/test";
import { sessionComputer } from "../machines";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import { chooseVoice, readVoiceChoice, voiceRequest } from "./choice";
import { createMockReadAloud } from "./mock";

const row = (id: string, kind: string, serverId?: string, state = "connected") => ({
  id,
  kind,
  state: { state },
  ...(serverId && { serverId }),
});
const rows = [row("local", "local", "server-a"), row("c1", "ssh", "server-b")];
const source = createMockReadAloud();
const read = (session = "c1", machines = rows) => voiceRequest(machines, session, () => source);

beforeEach(() => localStorage.clear());

test("until a choice is made, what an earlier version kept is used", () => {
  expect(read()).toMatchObject({ from: "local", voice: null });
  writeSavedSetting("readAloud.from", "server-b");
  writeSavedSetting("readAloud.modelVoice", "am_michael");
  expect(read("local")).toEqual({ from: "c1", voice: "am_michael", speed: 1 });
  writeSavedSetting("readAloud.from", "device");
  expect(readVoiceChoice().kind).toBe("device");
  expect(read()).toBeNull();
});

test("a model and a service each keep their computer, and one can be the session's", () => {
  writeSavedSetting("readAloud.from", "server-b");
  chooseVoice({ kind: "cloud", service: "elevenlabs", cloudComputer: "server-a" });
  expect(read()).toEqual({
    from: "local",
    voice: null,
    cloud: { service: "elevenlabs", model: "eleven_flash_v2_5", voice: "george" },
    speed: 1,
  });
  chooseVoice({ kind: "model" });
  expect(read("local")).toMatchObject({ from: "c1" });
  chooseVoice({ modelComputer: sessionComputer });
  expect([read("local")?.from, read("c1")?.from]).toEqual(["local", "c1"]);
  expect(readVoiceChoice()).toMatchObject({ service: "elevenlabs", cloudComputer: "server-a" });
  expect(readSavedSetting("readAloud.from")).toBe("server-b");
});

test("a service without a key, consent or a model does not read, and nothing takes its place", async () => {
  chooseVoice({ kind: "cloud", service: "openrouter" });
  expect(read()).toBeNull();
  await source.setKey({ service: "openrouter", key: "example" });
  await source.consent({ service: "openrouter", given: true });
  expect(read()).toBeNull();
  writeSavedSetting("readAloud.openrouterModel", "hexgrad/kokoro-82m");
  expect(read()?.cloud).toEqual({
    service: "openrouter",
    model: "hexgrad/kokoro-82m",
    voice: null,
  });
});

test("the first voice of a service is only for its first model", () => {
  chooseVoice({ kind: "cloud", service: "elevenlabs" });
  writeSavedSetting("readAloud.elevenlabsModel", "eleven_multilingual_v2");
  expect(read()?.cloud?.voice).toBeNull();
  writeSavedSetting("readAloud.elevenlabsVoice", "sarah");
  expect(read()?.cloud?.voice).toBe("sarah");
});

test("a server that knows no services reads with its model only", () => {
  const status = source.status();
  const { cloud: _, ...old } = (status as { state: ReadAloudState }).state;
  const older = { ...source, status: () => ({ status: "available" as const, state: old }) };
  expect(voiceRequest(rows, "c1", () => older)).toMatchObject({ from: "local" });
  chooseVoice({ kind: "cloud" });
  expect(voiceRequest(rows, "c1", () => older)).toBeNull();
});
