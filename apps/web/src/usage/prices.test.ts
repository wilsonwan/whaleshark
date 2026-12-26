import { expect, test } from "vite-plus/test";
import { blank, changedPrices, mergeDraft } from "./prices";

test("names the prices that were added, changed and removed", () => {
  const price = (model: string, input: number, agent: string | null = null) => ({
    agent,
    model,
    input,
    output: 1,
    cacheRead: 1,
    cacheWrite: 1,
  });
  const before = [price("Reef", 1), price("Reef", 1, "fake"), price("Cod", 1)];
  const after = [price("Reef", 1, "fake"), price("Kelp", 1), price("Cod", 2)];
  expect(changedPrices(before, after).sort()).toEqual(["/cod", "/kelp", "/reef"]);
  expect(changedPrices(before, before)).toEqual([]);
});

test("draft edits and removals survive while untouched prices follow the other device", () => {
  const reef = { ...blank, model: "Reef", input: "1" };
  const specific = { ...reef, agent: "fake" };
  const removed = { ...reef, model: "Cod" };
  const edited = { ...reef, input: "2." };
  const updated = { ...specific, input: "3" };
  const gone = { ...reef, model: "Kelp" };
  expect(
    mergeDraft(
      [reef, specific, removed, gone],
      [edited, specific, gone],
      [{ ...reef, model: "REEF", input: "5" }, updated, removed],
    ),
  ).toEqual([edited, updated]);
});
