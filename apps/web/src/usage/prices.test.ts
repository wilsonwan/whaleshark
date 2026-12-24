import { expect, test } from "vite-plus/test";
import { changedPrices } from "./prices";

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
