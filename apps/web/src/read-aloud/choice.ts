import type {
  ReadAloudCloud,
  ReadAloudCloudVoice,
  ReadAloudService,
  SavedSettingName,
} from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { chosenConnection, isConnected, localMachine, useMachines } from "../machines";
import { readSavedSetting, watchSavedSettings, writeSavedSetting } from "../saved-settings";
import { useReadAloud } from "./context";
import { deviceSpeech, voiceFor } from "./device";
import type { ReadAloudSource } from "./source";

/** `readAloud.from` is this for a voice of the device itself, and otherwise names a computer. */
export const deviceVoice = "device";

export const speeds = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;

export const serviceNames: Record<ReadAloudService, string> = {
  xai: "xAI",
  groq: "Groq",
  openrouter: "OpenRouter",
  elevenlabs: "ElevenLabs",
  custom: "Custom",
};

/** What reads aloud in this app. */
export interface VoiceChoice {
  kind: "model" | "cloud" | "device";
  /** Null until one is chosen. */
  service: ReadAloudService | null;
  /** As in `SpeechChoice` of dictation. */
  modelComputer: string | null;
  cloudComputer: string | null;
}

const choiceSettings = [
  "readAloud.with",
  "readAloud.service",
  "readAloud.modelComputer",
  "readAloud.cloudComputer",
  "readAloud.from",
] as const;

/** Where the model and voice chosen for each service are kept. */
export const voiceSettings = {
  xai: { model: null, voice: "readAloud.xaiVoice" },
  groq: { model: "readAloud.groqModel", voice: "readAloud.groqVoice" },
  openrouter: { model: "readAloud.openrouterModel", voice: "readAloud.openrouterVoice" },
  elevenlabs: { model: "readAloud.elevenlabsModel", voice: "readAloud.elevenlabsVoice" },
  custom: { model: "readAloud.customModel", voice: "readAloud.customVoice" },
} as const;

/** The choice in use. Until one is made, what an earlier version kept. */
export function readVoiceChoice(): VoiceChoice {
  const kind = readSavedSetting("readAloud.with");
  if (kind !== null)
    return {
      kind,
      service: readSavedSetting("readAloud.service"),
      modelComputer: readSavedSetting("readAloud.modelComputer"),
      cloudComputer: readSavedSetting("readAloud.cloudComputer"),
    };
  const from = readSavedSetting("readAloud.from");
  const computer = from === deviceVoice || from === localMachine ? null : from;
  return {
    kind: from === deviceVoice ? "device" : "model",
    service: null,
    modelComputer: computer,
    cloudComputer: computer,
  };
}

/** Keeps a choice, with what the person did not change as it is now. */
export function chooseVoice(change: Partial<VoiceChoice>) {
  const next = { ...readVoiceChoice(), ...change };
  writeSavedSetting("readAloud.service", next.service);
  writeSavedSetting("readAloud.modelComputer", next.modelComputer);
  writeSavedSetting("readAloud.cloudComputer", next.cloudComputer);
  writeSavedSetting("readAloud.with", next.kind);
}

const watching = (names: readonly SavedSettingName[]) => (listener: () => void) =>
  watchSavedSettings(names, listener);
const watchChoice = watching(choiceSettings);
const watchVoices = watching(
  Object.values(voiceSettings).flatMap(({ model, voice }) => (model ? [model, voice] : [voice])),
);

export function useVoiceChoice(): VoiceChoice {
  const read = () => JSON.stringify(readVoiceChoice());
  return JSON.parse(useSyncExternalStore(watchChoice, read, read)) as VoiceChoice;
}

/** The service shown: the one chosen, else the first with a key. */
export function shownService(service: ReadAloudService | null, cloud: ReadAloudCloud) {
  return (
    cloud.services.find(({ id }) => id === service) ??
    cloud.services.find(({ keySet }) => keySet) ??
    cloud.services[0]
  );
}

type ServiceState = ReadAloudCloud["services"][number];

/** The model and voice to use with a service: those chosen, else those it begins with. */
export function cloudVoice(entry: ServiceState): ReadAloudCloudVoice {
  const names = voiceSettings[entry.id];
  const model = (names.model && readSavedSetting(names.model)) ?? entry.model;
  const chosen = readSavedSetting(names.voice);
  return {
    service: entry.id,
    model,
    voice: chosen ?? (model === entry.model ? entry.voice : null),
  };
}

export function useCloudVoice(entry: ServiceState): ReadAloudCloudVoice {
  const read = () => JSON.stringify(cloudVoice(entry));
  return JSON.parse(useSyncExternalStore(watchVoices, read, read)) as ReadAloudCloudVoice;
}

/** Whether a service can read: a key, consent, and a model where it needs one. */
/** What a service needs next before it can read, or null when it can. */
export function missingForService(entry: ServiceState) {
  if (!entry.keySet) return "key";
  if (!entry.consented) return "consent";
  return entry.hasModels && cloudVoice(entry).model === null ? "model" : null;
}

export const serviceReady = (entry: ServiceState) => missingForService(entry) === null;

/** What a reading asks the player for. */
export interface VoiceRequest {
  /** A connection's id, or `deviceVoice`. */
  from: string;
  /** A voice of the model, or the `voiceURI` of a voice of this device, or null for the first. */
  voice: string | null;
  /** Reads with a cloud service, through the connection. */
  cloud?: ReadAloudCloudVoice;
  speed: number;
}

interface Row {
  id: string;
  kind: string;
  serverId?: string;
  state: { state: string };
}

/** The connection that reads for a session on `session`, by the choice of a computer. */
export const readingMachine = (
  computer: string | null,
  machines: readonly Row[],
  session: string,
): string => chosenConnection(computer, machines, isConnected) ?? session;

/** The voice of the next reading for a session on `session`, or null when none is ready. */
export function voiceRequest(
  machines: readonly Row[],
  session: string,
  sourceFor: (machine: string) => ReadAloudSource | undefined,
): VoiceRequest | null {
  const choice = readVoiceChoice();
  const speed = readSavedSetting("readAloud.speed");
  if (choice.kind === "device") {
    const voice = readSavedSetting("readAloud.deviceVoice");
    return voiceFor(deviceSpeech()?.getVoices() ?? [], voice)
      ? { from: deviceVoice, voice, speed }
      : null;
  }
  const inCloud = choice.kind === "cloud";
  const from = readingMachine(
    inCloud ? choice.cloudComputer : choice.modelComputer,
    machines,
    session,
  );
  const status = sourceFor(from)?.status();
  if (status?.status !== "available") return null;
  const { model, cloud } = status.state;
  if (!inCloud)
    return model.download.state === "ready"
      ? { from, voice: readSavedSetting("readAloud.modelVoice"), speed }
      : null;
  const entry = cloud && shownService(choice.service, cloud);
  return entry && serviceReady(entry)
    ? { from, voice: null, cloud: cloudVoice(entry), speed }
    : null;
}

const never = () => () => {};
const none = () => undefined;

/** Whether a voice can read for the sessions on `session`, and which, at the moment of the call. */
export function useVoice(session: string): { ready: boolean; read: () => VoiceRequest | null } {
  const tools = useReadAloud();
  const { machines } = useMachines();
  const { kind, cloudComputer, modelComputer } = useVoiceChoice();
  const computer = kind === "cloud" ? cloudComputer : modelComputer;
  const source = tools?.sourceFor(readingMachine(computer, machines, session));
  useSyncExternalStore(source?.subscribe ?? never, source?.status ?? none, source?.status ?? none);
  const read = () => (tools ? voiceRequest(machines, session, tools.sourceFor) : null);
  const ready = useSyncExternalStore(
    watchVoices,
    () => read() !== null,
    () => false,
  );
  return { ready, read };
}
