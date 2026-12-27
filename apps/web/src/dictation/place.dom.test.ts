import { expect, test } from "vite-plus/test";
import { writeSavedSetting } from "../saved-settings";
import { createMockDictationSource } from "./mock-source";
import {
  chooseSpeech,
  differsBySession,
  readSpeechChoice,
  speechTarget,
  type SpeechChoice,
  type SpeechMachine,
} from "./place";
import { sessionComputer } from "../machines";

const server = "11111111-1111-4111-8111-111111111111";
const onServer: SpeechChoice = { cloud: false, modelComputer: server, cloudComputer: null };
const voice = (engines = true) => createMockDictationSource({ ticker: () => () => {}, engines });

function machine(id: string, more: Partial<SpeechMachine> = {}): SpeechMachine {
  return { id, name: id, local: false, active: true, source: voice(), ...more };
}
function away(id: string, more: Partial<SpeechMachine> = {}): SpeechMachine {
  const { source: _, ...row } = machine(id, more);
  return row;
}
const target = (choice: SpeechChoice, ...machines: SpeechMachine[]) =>
  speechTarget(choice, machines, "session");

async function allowed(id: string, provider: "openai" | "groq") {
  const source = voice();
  await source.setKey({ provider, key: "dummy" });
  await source.consent({ provider, given: true });
  return machine(id, { source });
}

test("dictation runs on the chosen computer by whichever way is connected, and never on a copy", () => {
  expect(
    target(onServer, away("a", { serverId: server }), machine("b", { serverId: server })),
  ).toMatchObject({ ok: true, machine: "b", engine: "local" });
  expect(target(onServer, away("a", { serverId: server }), machine("copy"))).toMatchObject({
    ok: false,
  });
});

test("the cloud service is reached from its own computer, and its model from another", async () => {
  const cloud = await allowed("keys", "groq");
  const choice: SpeechChoice = {
    cloud: true,
    provider: "groq",
    modelComputer: "strong",
    cloudComputer: "keys",
  };
  const strong = machine("strong");
  expect(target(choice, cloud, strong)).toMatchObject({ machine: "keys", engine: "groq" });
  expect(target({ ...choice, provider: "openai" }, cloud, strong)).toMatchObject({
    machine: "strong",
    engine: "local",
  });
  expect(target({ ...choice, cloud: false }, cloud, strong)).toMatchObject({
    machine: "strong",
    engine: "local",
  });
  expect(target(choice, away("keys"), strong)).toMatchObject({
    ok: false,
    message: "keys is not connected. It holds the key for the speech service.",
  });
});

test("the computer of the session can be chosen, also with an older server on it", () => {
  const choice = { ...onServer, modelComputer: sessionComputer };
  const here = machine("here", { local: true });
  expect(target(choice, here, machine("session"))).toMatchObject({ machine: "session" });
  const older = target(choice, here, machine("session", { source: voice(false) }));
  expect(older).toMatchObject({ ok: true, machine: "session" });
  expect(older).not.toHaveProperty("engine");
  expect(target({ ...onServer, modelComputer: null }, here, machine("session"))).toMatchObject({
    machine: "here",
  });
});

test("what an earlier version kept for each computer holds until one choice is made for all", () => {
  writeSavedSetting("dictation.cloud", true, "b");
  writeSavedSetting("dictation.provider", "groq", "b");
  const machines = [machine("a"), machine("b")];
  expect(differsBySession(machines)).toBe(true);
  expect(readSpeechChoice(machines, "a")).toMatchObject({ cloud: false });
  const kept = readSpeechChoice(machines, "b");
  expect(kept).toMatchObject({ cloud: true, provider: "groq", cloudComputer: null });
  chooseSpeech(kept, { modelComputer: "a" });
  expect(differsBySession(machines)).toBe(false);
  for (const session of ["a", "b"])
    expect(readSpeechChoice(machines, session)).toEqual({ ...kept, modelComputer: "a" });
});

test("a missing computer uses the shared name and cannot take audio through another connection", () => {
  const choice = { ...onServer, cloud: true, cloudComputer: server };
  const result = speechTarget(choice, [machine("session")], "session", () => ({
    name: "Kiln",
    saved: false,
    connect: () => {},
  }));
  expect(result).toMatchObject({
    ok: false,
    message: "Kiln is not connected. It holds the key for the speech service.",
  });
  expect(target(onServer, machine("Kiln", { serverId: server, connected: false }))).toMatchObject({
    ok: false,
    message: "Kiln is not connected. It runs the speech model.",
  });
});
