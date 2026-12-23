import { languageNames, tokenize } from "./tokenize";
import type { TokenizerAnswer, TokenizerRequest } from "./tokenizer";

const answer = (message: TokenizerAnswer) => self.postMessage(message);

self.addEventListener("message", ({ data }: MessageEvent<TokenizerRequest>) => {
  tokenize(data.lang, data.text).then(
    (code) => answer({ kind: "code", id: data.id, code }),
    () => answer({ kind: "failed", id: data.id }),
  );
});

answer({ kind: "ready", names: languageNames });
