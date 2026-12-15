import { expect, test } from "vite-plus/test";
import { modelSections, searchModels } from "./model-sections";

const row = (name: string, provider?: string, model = `${provider}/${name}`) => ({
  agent: "opencode",
  model,
  name,
  provider,
});
const shown = (rows: { name: string; provider?: string }[]) =>
  rows.map(({ name, provider }) => (provider ? `${name} · ${provider}` : name));

test("sections follow the order providers are first listed, and keep the order of models", () => {
  const sections = modelSections([
    row("B1", "Beta"),
    row("A1", "Alpha"),
    row("B2", "Beta"),
    row("Own"),
  ]);
  expect(sections?.map(({ provider, rows }) => [provider, rows.map(({ name }) => name)])).toEqual([
    [undefined, ["Own"]],
    ["Beta", ["B1", "B2"]],
    ["Alpha", ["A1"]],
  ]);
});

test("there are no sections for one provider or none", () => {
  expect(modelSections([row("A"), row("B")])).toBeUndefined();
  expect(modelSections([row("A", "Alpha"), row("B", "Alpha")])).toBeUndefined();
  expect(modelSections([])).toBeUndefined();
});

test("the best match comes first: the name whole, its start, a word in it, then the provider", () => {
  const rows = [
    row("Large", "Step Cloud"),
    row("Big Step", "One"),
    row("Step 5", "One"),
    row("Step", "Two"),
  ];
  expect(shown(searchModels(rows, " step "))).toEqual([
    "Step · Two",
    "Step 5 · One",
    "Big Step · One",
    "Large · Step Cloud",
  ]);
});

test("the words of a search can be shared between the name and the provider", () => {
  const rows = [row("Step 5", "Global"), row("Step 5", "China"), row("Flash", "China")];
  expect(shown(searchModels(rows, "step china"))).toEqual(["Step 5 · China"]);
  expect(searchModels(rows, "step moon")).toEqual([]);
  expect(searchModels(rows, " ")).toEqual(rows);
});
