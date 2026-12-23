import type { HighlightedCode } from "./highlight";

export interface Tokenizer {
  /** The display name of every language it knows, by its id and its aliases. */
  names: ReadonlyMap<string, string>;
  /** Resolves null for a language it does not know. */
  tokenize(lang: string, text: string): Promise<HighlightedCode | null>;
}

export interface TokenizerRequest {
  id: number;
  lang: string;
  text: string;
}

export type TokenizerAnswer =
  | { kind: "ready"; names: ReadonlyMap<string, string> }
  | { kind: "code"; id: number; code: HighlightedCode | null }
  | { kind: "failed"; id: number };

interface Waiting {
  resolve(code: HighlightedCode | null): void;
  reject(error: Error): void;
}

async function pageTokenizer(): Promise<Tokenizer> {
  const { languageNames, tokenize } = await import("./tokenize");
  return { names: languageNames, tokenize };
}

/** Rejects when the worker cannot start. Calls `ended` when it ends after that. */
function workerTokenizer(worker: Worker, ended: () => void): Promise<Tokenizer> {
  const waiting = new Map<number, Waiting>();
  let lastId = 0;
  let ready = false;
  function tokenize(lang: string, text: string) {
    const id = ++lastId;
    return new Promise<HighlightedCode | null>((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      worker.postMessage({ id, lang, text } satisfies TokenizerRequest);
    });
  }
  return new Promise((resolve, reject) => {
    worker.addEventListener("error", () => {
      worker.terminate();
      if (!ready) return reject(new Error("The highlighter's worker did not start"));
      ended();
      for (const code of waiting.values()) code.reject(new Error("The highlighter's worker ended"));
      waiting.clear();
    });
    worker.addEventListener("message", ({ data }: MessageEvent<TokenizerAnswer>) => {
      if (data.kind === "ready") {
        ready = true;
        return resolve({ names: data.names, tokenize });
      }
      const result = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.kind === "code") result?.resolve(data.code);
      else result?.reject(new Error("The code could not be highlighted"));
    });
  });
}

/**
  Colours code in a worker, or in the page where a worker cannot start. Calls `ended` when the
  tokenizer it gave stops working. What was asked of it and is not answered then rejects.
*/
export async function startTokenizer(ended: () => void): Promise<Tokenizer> {
  if (typeof Worker === "undefined") return pageTokenizer();
  try {
    return await workerTokenizer(
      new Worker(new URL("./tokenize.worker.ts", import.meta.url), { type: "module" }),
      ended,
    );
  } catch {
    return pageTokenizer();
  }
}
