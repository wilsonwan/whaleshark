export interface VoicePaths {
  model: string;
  tokenizer: string;
  lexicons: readonly string[];
  /** The file of each voice, by its id. */
  voices: Readonly<Record<string, string>>;
  /** The folder of the native runtime, when it is not the one its Node package ships. */
  runtime?: string;
}

/** Makes speech in the voice program. Its calls never overlap. */
export interface VoiceBackend {
  /** Samples at 24 kHz, mono. */
  speak(text: string, voice: string, speed: number): Promise<Int16Array>;
  close(): Promise<void>;
}
