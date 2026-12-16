import type { VoiceBackend } from "./voice-backend.ts";

export interface FakeVoiceScript {
  /** Samples made for each character of text. */
  samplesPerCharacter?: number;
  /** How long each call takes, in milliseconds. */
  delayMs?: number;
  /** A text that holds this fails. */
  failOn?: string;
  /** A text that holds this ends the program. */
  crashOn?: string;
}

/** A voice for tests: a ramp of samples in proportion to the text, at a set pace. */
export function fakeVoice(script: FakeVoiceScript): VoiceBackend {
  return {
    async speak(text, _voice, speed) {
      if (script.crashOn && text.includes(script.crashOn)) process.exit(3);
      if (script.failOn && text.includes(script.failOn)) throw new Error("The fake voice failed");
      await new Promise((resolve) => setTimeout(resolve, script.delayMs ?? 0));
      const count = Math.round((text.length * (script.samplesPerCharacter ?? 10)) / speed);
      return Int16Array.from({ length: count }, (_, index) => index % 100);
    },
    close: async () => {},
  };
}
