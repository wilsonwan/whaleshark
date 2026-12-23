import { startTokenizer, type Tokenizer } from "./tokenizer";

/** A run of text and the class that colours it. An empty class keeps the text colour. */
export interface CodeToken {
  content: string;
  className: string;
}

export type HighlightedCode = CodeToken[][];

let names: ReadonlyMap<string, string> | null = null;
let tokenizer: Promise<Tokenizer> | null = null;

/**
  The language's display name, from the name a fence gives it in any case or as an alias. Until
  the highlighter has loaded, and for a language it does not know, the name as written.
*/
export function languageName(lang: string | null): string {
  if (!lang) return "Text";
  return names?.get(lang.toLowerCase()) ?? lang;
}

const cacheLimit = 500;
const results = new Map<string, HighlightedCode | null>();
const running = new Map<string, Promise<HighlightedCode | null>>();

const keyOf = (lang: string, text: string) => `${lang.toLowerCase()}\u0000${text}`;

/** The result when highlighting is done: tokens, or null for a language it does not know. */
export function highlightedNow(lang: string, text: string): HighlightedCode | null | undefined {
  return results.get(keyOf(lang, text));
}

/** Highlights code once per language and text. Resolves null for an unknown language. */
export function highlight(lang: string, text: string): Promise<HighlightedCode | null> {
  const key = keyOf(lang, text);
  if (results.has(key)) return Promise.resolve(results.get(key)!);
  let pending = running.get(key);
  if (!pending) {
    tokenizer ??= startTokenizer(() => {
      tokenizer = null;
    });
    pending = tokenizer
      .then((started) => {
        names = started.names;
        return started.tokenize(lang, text);
      })
      .then(
        (result) => {
          running.delete(key);
          results.set(key, result);
          if (results.size > cacheLimit) results.delete(results.keys().next().value!);
          return result;
        },
        () => {
          running.delete(key);
          return null;
        },
      );
    running.set(key, pending);
  }
  return pending;
}
