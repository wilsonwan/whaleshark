import { dictationWord } from "@whaleshark/protocol";
import type { Spelling } from "./correction.ts";

export interface VocabularyScore {
  terms: number;
  recovered: number;
  others: number;
  changed: number;
}

function termsByFirstWord(entries: readonly Spelling[]) {
  const byFirst = new Map<string, { term: string; prefix: number; length: number }[]>();
  for (const { term } of entries) {
    const words = Array.from(term.matchAll(dictationWord));
    const first = words[0];
    const choices = byFirst.get(first[0]) ?? [];
    choices.push({ term, prefix: first.index, length: words.length });
    byFirst.set(first[0], choices);
  }
  for (const choices of byFirst.values()) choices.sort((a, b) => b.term.length - a.term.length);
  return byFirst;
}

function units(text: string, terms: ReturnType<typeof termsByFirstWord>) {
  const words = Array.from(text.matchAll(dictationWord));
  const result: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const match = terms.get(word[0])?.find(({ term, prefix, length }) => {
      const last = words[i + length - 1];
      const start = word.index - prefix;
      return (
        start >= 0 &&
        last &&
        last.index + last[0].length <= start + term.length &&
        text.startsWith(term, start)
      );
    });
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
  const index = termsByFirstWord(entries);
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
