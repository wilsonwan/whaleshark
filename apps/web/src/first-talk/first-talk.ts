import type { SpeechTarget } from "../dictation";
import type { ReadAloudSource } from "../read-aloud";

/** What a press on the microphone or on voice still needs before it can start. */
export interface FirstTalk {
  kind: "dictation" | "conversation";
  /** The connection of the session it is for. */
  machine: string;
  /** Where speech is to become text. */
  target: Extract<SpeechTarget, { ok: true }>;
  /** Whether speech has nothing yet that turns it into text. */
  model: boolean;
  /** Where the voice that reads answers aloud is still to be downloaded. */
  voice: ReadAloudSource | null;
  /** Does what was pressed, once everything is there. */
  start: (target: SpeechTarget) => void;
}
