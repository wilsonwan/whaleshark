import { expect, test } from "vite-plus/test";
import { blank, changedPrices, mergeDraft, drafts, validate } from "./prices";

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

test("cache defaults, explicit free rates and prices behind mappings survive editing", () => {
  const row = { ...blank, model: "reef", input: "2.25", output: "0", cacheWrite: "0" };
  expect(validate([{ ...row, input: "" }]).errors[0]?.input).toBeTruthy();
  expect(validate([{ ...row, output: "" }]).errors[0]?.output).toBeTruthy();
  const prices = validate([row]).rows!;
  expect(prices).toEqual([
    { agent: null, model: "reef", input: 2.25, output: 0, cacheRead: 2.25, cacheWrite: 0 },
  ]);
  const aliases = [{ agent: null, model: "reef", countAs: "bay" }];
  const loaded = drafts(prices, aliases);
  expect(validate(loaded)).toMatchObject({ rows: prices, aliases });
  expect(validate([{ ...loaded[0]!, input: "1." }], prices)).toMatchObject({
    rows: prices,
    aliases,
  });
  const newer = { ...row, input: "7" };
  const mapped = { ...row, countAs: "bay" };
  expect(mergeDraft([row], [mapped], [newer])).toEqual([{ ...newer, countAs: "bay" }]);
  expect(mergeDraft([row], [newer], [mapped])).toEqual([{ ...newer, countAs: "bay" }]);
  expect(validate(loaded.map((r) => ({ ...r, countAs: "" })))).toMatchObject({
    rows: prices,
    aliases: [],
  });
  expect(
    validate([...loaded, { ...blank, agent: "pi", model: "Bay", countAs: "REEF" }]).errors[1]
      ?.countAs,
  ).toBeTruthy();
});
