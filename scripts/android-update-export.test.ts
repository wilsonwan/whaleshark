import { expect, test } from "vite-plus/test";
import { updateExamples } from "./android-update-export.ts";

test("the examples hold good and bad cases that the desktop app tells apart", () => {
  const { lists, signatures } = updateExamples();
  expect(signatures.filter(({ ok }) => ok).map(({ name }) => name)).toEqual([
    "good",
    "no final newline",
    "carriage returns",
    "key without a newline",
  ]);
  expect(lists.map(({ version }) => version).filter(Boolean)).toEqual(["1.2.3", "1.2.4"]);
  expect(lists.length).toBeGreaterThan(15);
});
