import { dictationWord } from "@whaleshark/protocol";

export function preferredSpellings(entries: readonly { term: string }[]) {
  const byFirst = new Map<string, { term: string; prefix: number; length: number }[]>();
  for (const { term } of entries) {
    const words = Array.from(term.matchAll(dictationWord));
    const first = words[0];
    const choices = byFirst.get(first[0]) ?? [];
    choices.push({ term, prefix: first.index, length: words.length });
    byFirst.set(first[0], choices);
  }
  for (const choices of byFirst.values())
    choices.sort((a, b) => b.length - a.length || b.term.length - a.term.length);
  return (text: string, words: RegExpExecArray[], i: number) => {
    const word = words[i];
    return byFirst.get(word[0])?.find(({ term, prefix, length }) => {
      const last = words[i + length - 1];
      const start = word.index - prefix;
      return (
        start >= 0 &&
        last &&
        last.index + last[0].length <= start + term.length &&
        text.startsWith(term, start)
      );
    });
  };
}
