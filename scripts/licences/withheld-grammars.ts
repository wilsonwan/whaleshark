import type { Plugin } from "vite-plus";
import { withheldLanguages } from "../../apps/web/src/markdown/withheld.ts";

/** Empties the imports of the withheld grammars in Shiki's language list. */
export function withoutGrammars(code: string, languages: readonly string[]): string {
  return languages.reduce((rest, language) => {
    const parts = rest.split(`import("@shikijs/langs/${language}")`);
    if (parts.length !== 2)
      throw new Error(`Shiki's list imports the withheld grammar ${language} in no known way`);
    return parts.join("Promise.resolve({ default: [] })");
  }, code);
}

export function withheldGrammars(): Plugin {
  return {
    name: "withheld-grammars",
    apply: "build",
    transform: {
      filter: { id: /\/shiki\/dist\/langs-bundle-full-[^/]+\.mjs$/ },
      handler: (code) => ({ code: withoutGrammars(code, withheldLanguages), map: null }),
    },
  };
}
