import { expect, test } from "vite-plus/test";
import { modelList } from "./models.ts";
import { recommendModel } from "./recommendation.ts";

const { models } = modelList;
const laptop = { memory: 16e9, threads: 16, gpu: false };

test("every model lists as many languages as it says", () => {
  for (const { languages, hears } of models)
    expect(new Set(hears).size).toBe(languages === "English" ? 1 : parseInt(languages));
});

test.each([
  [["en-GB"], "cohere-2-nano"],
  [["sv-SE", "en"], "parakeet-tdt-v3"],
  [["en", "is"], "cohere-2-nano"],
  [["is", "en"], null],
])("a person who speaks %s is offered %s", (languages, model) => {
  expect(recommendModel(models, languages, laptop)).toBe(model);
});

test("a computer that is too small or too slow is offered less, and then nothing", () => {
  const offer = (languages: string[], computer: Partial<typeof laptop>) =>
    recommendModel(models, languages, { ...laptop, ...computer });
  expect(offer(["en"], { memory: 2e9 })).toBe("cohere-2-nano");
  expect(offer(["en"], { memory: 1e9 })).toBeNull();
  expect(offer(["en"], { threads: 2 })).toBe("cohere-2-nano");
  expect(offer(["en"], { threads: 1 })).toBeNull();
  expect(offer(["th"], { threads: 4 })).toBeNull();
  expect(offer(["th"], { threads: 4, gpu: true })).toBe("qwen3-asr-0.6b");
  const slowFirst = models.toSorted((a, b) => b.bytes - a.bytes);
  expect(recommendModel(slowFirst, ["en"], laptop)).toBe("cohere-2");
  expect(recommendModel(slowFirst, ["en"], { ...laptop, memory: 2.4e9 })).toBe("qwen3-asr-0.6b");
});

test("Whisper Small is a pinned, manually selected translation model", () => {
  const model = models.find(({ id }) => id === "whisper-small");
  expect(model).toMatchObject({
    repository: "handy-computer/whisper-small-gguf",
    file: "whisper-small-Q5_K_M.gguf",
    revision: "4afdc7942ecf1997f359deae48a63506b062eac4",
    sha256: "326cd00c3e7217c751667c7c1600eaf7e0de174e186ca2c16b4bf590251c3c3b",
    bytes: 193_749_056,
    licence: "Apache-2.0",
    canTranslateToEnglish: true,
  });
  expect(model?.languageCodes).toContain("fr");
  expect(recommendModel([model!], ["fr"], laptop)).toBeNull();
});
