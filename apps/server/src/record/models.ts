import { createHmac, randomBytes } from "node:crypto";

const words: ReadonlySet<string> = new Set(
  `air alpha anthropic beta chat claude code codestral coder codex command composer deepseek default
   devstral dev exp experimental fable fast flash free gemini gemma glm google gpt grok haiku high
   instruct kimi latest lite llama low magistral max medium meta mini minimax mistral mixtral moonshot
   moonshotai nano nemotron nova non o openai opus oss phi plus preview pro qwen r reasoner reasoning
   sonnet spark thinking turbo ultra v x xai xhigh zai`.split(/\s+/),
);

const part = /^(?:([a-z]*)(\d{1,4}(?:\.\d{1,3})?)([a-z]?)|([a-z]+)|\d{8})$/;
const maxModelLength = 80;
const maxModels = 1000;

function isKnownPart(text: string): boolean {
  const match = part.exec(text);
  if (!match) return false;
  const [, before, , after, word] = match;
  if (word !== undefined) return words.has(word);
  return (!before || words.has(before)) && (!after || "bkmo".includes(after));
}

/** Whether every part of a model's name is a public model word or a short number. */
export function isPublicModel(name: string): boolean {
  return (
    name.length <= maxModelLength &&
    name
      .toLowerCase()
      .split(/[-_/:@[\]]+/)
      .every((text) => text === "" || isKnownPart(text)) &&
    /[a-z]/i.test(name)
  );
}

export const otherModel = /^other-[1-9]\d{0,3}$/;

export interface ModelNumbersFile {
  salt: string;
  /** The keyed digest of each name, in the order of their numbers. */
  models: string[];
}

/**
 * Names models without saying what a person called them. A name made of public words stays. Any
 * other becomes `other-1`, `other-2` and so on, and keeps its number as long as the file it is
 * saved in, which holds only digests.
 */
export class ModelNumbers {
  #salt: string;
  #models: string[];
  #changed = false;

  constructor(saved?: ModelNumbersFile) {
    this.#salt = saved?.salt ?? randomBytes(16).toString("hex");
    this.#models = [...(saved?.models ?? [])];
  }

  name(model: string): string {
    if (isPublicModel(model) || otherModel.test(model)) return model;
    const digest = createHmac("sha256", this.#salt).update(model).digest("hex").slice(0, 32);
    let index = this.#models.indexOf(digest);
    if (index === -1) {
      if (this.#models.length >= maxModels) return "other";
      index = this.#models.push(digest) - 1;
      this.#changed = true;
    }
    return `other-${index + 1}`;
  }

  /** What to save, once for each change. */
  takeChanged(): ModelNumbersFile | undefined {
    if (!this.#changed) return undefined;
    this.#changed = false;
    return { salt: this.#salt, models: [...this.#models] };
  }
}
