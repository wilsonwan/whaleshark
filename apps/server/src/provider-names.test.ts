import { expect, test } from "vite-plus/test";
import { providerName } from "./provider-names.ts";

test("a well-known provider has its proper name, and any other its id", () => {
  expect(["openai", "openrouter", "deepseek"].map(providerName)).toEqual([
    "OpenAI",
    "OpenRouter",
    "DeepSeek",
  ]);
  expect(["my-proxy", "constructor"].map(providerName)).toEqual(["my-proxy", "constructor"]);
});
