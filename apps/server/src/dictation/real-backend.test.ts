import { expect, test, vi } from "vite-plus/test";
import { createRealBackend } from "./real-backend.ts";

const transcribe = vi.hoisted(() =>
  vi.fn(async (_pcm: Float32Array, _options: unknown) => ({ text: "Bonjour", language: "fr" })),
);
vi.mock("transcribe-cpp", () => ({
  getAvailableBackendsAsync: async () => [],
  version: () => ({ version: "test" }),
  TranscribeModel: {
    load: async () => ({
      capabilities: {
        supportsStreaming: false,
        supportsTranslate: true,
        translateTargetLanguages: ["en"],
        languages: ["en", "fr"],
      },
      supports: (feature: string) => feature === "transcript_style",
      transcribe,
      createVadSession: () => ({ dispose: () => {} }),
      dispose: () => {},
    }),
  },
}));

test("local speech leaves detection automatic or passes a language and an English translation task", async () => {
  const backend = await createRealBackend();
  try {
    expect(await backend.load({ model: "local", voiceDetection: "voice" }, "cpu")).toMatchObject({
      languageCodes: ["en", "fr"],
      canTranslateToEnglish: true,
    });
    const pcm = Int16Array.of(4096);
    expect(await backend.transcribe(pcm, [], { language: null })).toEqual({
      text: "Bonjour",
      language: "fr",
    });
    expect(transcribe.mock.calls[0]?.[1]).toEqual({});
    await backend.transcribe(pcm, [], { language: "fr", removeFillers: false });
    expect(transcribe.mock.calls[1]?.[1]).toEqual({ language: "fr", transcriptStyle: "verbatim" });
    transcribe.mockResolvedValueOnce({ text: "Hello", language: "fr" });
    expect(await backend.transcribe(pcm, [], { language: "fr", translateToEnglish: true })).toEqual(
      { text: "Hello", language: "en" },
    );
    expect(transcribe.mock.calls[2]?.[1]).toEqual({
      language: "fr",
      targetLanguage: "en",
      task: "translate",
    });
  } finally {
    await backend.close();
  }
});
