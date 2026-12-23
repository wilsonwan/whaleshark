import type { SavedSettingName } from "@whaleshark/protocol";
import { inSentence } from "../machines";
import { changedOnAnotherDevice, markSeen, seenBeside } from "../saved-settings";
import { providerNames } from "./display";
import { choiceSettings, type SpeechEngine } from "./place";

const recordings: SavedSettingName[] = ["dictation.sendRecordings"];

/**
 * Says where speech goes as a dictation starts, when another device moved it since the last one
 * here. Undefined otherwise. Until the first one, speech is taken to stay with the session.
 */
export function movedSpeech(
  { machine, name, engine }: { machine: string; name: string; engine: SpeechEngine },
  isAtSession: boolean,
): string | undefined {
  const place = `${machine} ${engine}`;
  const last = seenBeside("speech");
  const isElsewhere = last === undefined ? !isAtSession || engine !== "local" : last !== place;
  const isMoved = isElsewhere && changedOnAnotherDevice(choiceSettings);
  markSeen(choiceSettings, { speech: place });
  if (!isMoved) return undefined;
  const to = engine === "local" ? "" : `${providerNames[engine]} through `;
  return `Speech now goes to ${to}${inSentence(name)}, as chosen on another device.`;
}

/** The same for a recording that is sent as it is. */
export function recordingsTurnedOn(): string | undefined {
  const isNew = changedOnAnotherDevice(recordings);
  markSeen(recordings);
  return isNew ? "Recordings are now sent as raw audio, as chosen on another device." : undefined;
}
