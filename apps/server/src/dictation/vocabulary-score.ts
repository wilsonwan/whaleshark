import { dictationWord } from "@whaleshark/protocol";
import { preferredSpellings } from "./preferred-spellings.ts";
import type { Spelling } from "./correction.ts";

export interface VocabularyScore {
  terms: number;
  recovered: number;
  others: number;
  changed: number;
}

function units(text: string, terms: ReturnType<typeof preferredSpellings>) {
  const words = Array.from(text.matchAll(dictationWord));
  const result: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const match = terms(text, words, i);
    result.push(match?.term ?? word[0]);
    if (match) i += match.length - 1;
  }
  return result;
}

/** Aligns exact spellings in order, counting a multiword term once. An unmatched
 * reference word outside a term counts as changed, including a deletion. */
export function scoreVocabulary(
  entries: readonly Spelling[],
  expected: string,
  heard: string,
): VocabularyScore {
  const names = new Set(entries.map((entry) => entry.term));
  const index = preferredSpellings(entries);
  const reference = units(expected, index);
  const actual = units(heard, index);
  const terms = reference.filter((word) => names.has(word)).length;
  const others = reference.length - terms;
  const matched = new Uint32Array(actual.length + 1);
  const recovered = new Uint32Array(actual.length + 1);
  for (const word of reference) {
    const listed = names.has(word);
    let diagonal = 0,
      previousTerms = 0;
    for (let j = 1; j <= actual.length; j++) {
      const above = matched[j],
        aboveTerms = recovered[j];
      if (word === actual[j - 1]) {
        matched[j] = diagonal + 1;
        recovered[j] = previousTerms + Number(listed);
      } else if (
        matched[j - 1] > above ||
        (matched[j - 1] === above && recovered[j - 1] > aboveTerms)
      ) {
        matched[j] = matched[j - 1];
        recovered[j] = recovered[j - 1];
      }
      diagonal = above;
      previousTerms = aboveTerms;
    }
  }
  const hits = recovered[actual.length];
  return { terms, recovered: hits, others, changed: others - (matched[actual.length] - hits) };
}

export function figures({ terms, recovered, others, changed }: VocabularyScore) {
  const rate = (n: number, total: number) =>
    total === 0 ? "n/a" : ((100 * n) / total).toFixed(2) + "%";
  return `Term recall ${recovered}/${terms} (${rate(recovered, terms)}), false replacements ${changed}/${others} (${rate(changed, others)})`;
}
