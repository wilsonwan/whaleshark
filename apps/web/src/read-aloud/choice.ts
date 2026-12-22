import { readSavedSetting } from "../saved-settings/store";

/** `readAloud.from` is this for a voice of the device itself, and otherwise a connection's id. */
export const deviceVoice = "device";

export const speeds = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;

/** The voice and speed the next reading starts with. */
export function chosenVoice() {
  const from = readSavedSetting("readAloud.from");
  return {
    from,
    voice: readSavedSetting(
      from === deviceVoice ? "readAloud.deviceVoice" : "readAloud.modelVoice",
    ),
    speed: readSavedSetting("readAloud.speed"),
  };
}
