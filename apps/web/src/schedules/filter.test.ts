import { expect, test } from "vite-plus/test";
import { sample, summary } from "./fixtures";
import { shown } from "./filter";
import { overview, type Row } from "./source";

const detail = overview(sample);
const row = (enabled: boolean, outcome?: "failed" | "missed" | "no-work"): Row => {
  const base = summary();
  return { ...base, data: { ...base.data, enabled, lastRun: outcome ? { outcome, at: 1 } : null } };
};

test("Last run failed shows only rows whose last run failed", () => {
  expect(shown(row(true, "failed"), detail, "failed", "")).toBe(true);
  expect(shown(row(true, "missed"), detail, "failed", "")).toBe(false);
  expect(shown(row(false), detail, "failed", "")).toBe(false);
});

test("On and Off follow the switch, and the search matches every word of the name", () => {
  expect(shown(row(true), detail, "on", "")).toBe(true);
  expect(shown(row(true), detail, "off", "")).toBe(false);
  expect(shown(row(false), detail, "off", "builds review")).toBe(true);
  expect(shown(row(false), detail, "all", "deploy")).toBe(false);
  expect(shown(row(false), undefined, "all", "review")).toBe(false);
  expect(shown(row(false), undefined, "all", " ")).toBe(true);
});
