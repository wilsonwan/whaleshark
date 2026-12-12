import { expect, test } from "vite-plus/test";
import { dictationWord, wordListEntrySchema } from "@whaleshark/protocol";
import { vocabulary } from "./correction.ts";
import { figures, scoreVocabulary } from "./vocabulary-score.ts";
import data from "./vocabulary.json" with { type: "json" };

test("the comparison counts exact terms once and measures the other words separately", () => {
  const entries = [
    { term: "GitHub", heardAs: [] },
    { term: "Base UI", heardAs: [] },
  ];
  const expected = "Try GitHub or Base UI and GitHub again.";
  expect(
    scoreVocabulary(
      [
        { term: "C++", heardAs: [] },
        { term: ".env", heardAs: [] },
      ],
      "Try C++ or .env",
      "Try C++ or env",
    ),
  ).toEqual({ terms: 2, recovered: 1, others: 2, changed: 0 });
  expect(scoreVocabulary(entries, "Base UI", "Base UIKit").recovered).toBe(0);
  expect(scoreVocabulary(entries, expected, "Try github or Base UI and GitHub once.")).toEqual({
    terms: 3,
    recovered: 2,
    others: 4,
    changed: 1,
  });
  expect(scoreVocabulary(entries, expected, "GitHub or Base, UI and git hub again.")).toEqual({
    terms: 3,
    recovered: 1,
    others: 4,
    changed: 1,
  });
  expect(scoreVocabulary(entries, "make file changes", "Makefile changes")).toEqual({
    terms: 0,
    recovered: 0,
    others: 3,
    changed: 2,
  });
  expect(scoreVocabulary(entries, "GitHub", "GitHub GitHub")).toEqual({
    terms: 1,
    recovered: 1,
    others: 0,
    changed: 0,
  });
});

test("correction recovers at least 90% of listed terms and changes at most 0.5% of other words", () => {
  const entries = data.entries.map((entry) => wordListEntrySchema.parse(entry));
  const { correct } = vocabulary(entries);
  const total = { terms: 0, recovered: 0, others: 0, changed: 0 };
  let near = 0;
  for (const { heard, expected } of data.sentences) {
    const before = scoreVocabulary(entries, expected, heard);
    expect(before.recovered).toBe(0);
    expect(before.changed).toBe(0);
    const others = entries.reduce((text, entry) => text.replaceAll(entry.term, " "), expected);
    near += Array.from(others.matchAll(dictationWord)).filter((word) =>
      data.near.includes(word[0].toLowerCase()),
    ).length;
    const result = scoreVocabulary(entries, expected, correct(heard));
    total.terms += result.terms;
    total.recovered += result.recovered;
    total.others += result.others;
    total.changed += result.changed;
  }
  process.stdout.write(figures(total) + "\n");
  expect(entries.length).toBeGreaterThanOrEqual(25);
  expect(data.sentences.length).toBeGreaterThanOrEqual(60);
  expect(total.terms).toBeGreaterThanOrEqual(100);
  expect(total.others).toBeGreaterThanOrEqual(1500);
  expect(near).toBeGreaterThanOrEqual(150);
  expect(total.recovered / total.terms).toBeGreaterThanOrEqual(0.9);
  expect(total.changed / total.others).toBeLessThanOrEqual(0.005);
});
