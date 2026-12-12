import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";
import { prices, readPrices } from "./prices.ts";

test("the shipped table is valid and specific rates take precedence over any-agent rates", () => {
  const shipped = readPrices(fileURLToPath(new URL("./prices.json", import.meta.url)));
  expect(shipped.rows.length).toBeGreaterThan(0);
  const model = "gpt-5.6-sol";
  const row = { agent: null, model, input: 0.000001, output: 0, cacheRead: 0, cacheWrite: 0 };
  expect(prices([])("codex", model)?.input).toBe(5_000_000n);
  expect(prices([row])("codex", model.toUpperCase())?.input).toBe(1n);
  expect(prices([row])("copilot", model)?.input).toBe(4_000_000n);
  expect(prices([{ ...row, agent: "copilot" }])("copilot", model)?.input).toBe(1n);
  expect(prices([])("codex", model)?.input).toBe(5_000_000n);
});
test("the build rejects a bad date, duplicate price, invalid JSON, extra row or extra byte", () => {
  const dir = mkdtempSync(join(tmpdir(), "rates-"));
  const path = join(dir, "prices.json");
  try {
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      agent: null,
      model: "m" + i,
      input: 1,
      output: 2,
      cacheRead: 0,
      cacheWrite: 0,
    }));
    const valid = JSON.stringify({ asOf: "2026-01-01", rows }).padEnd(256 * 1024);
    writeFileSync(path, valid);
    expect(readPrices(path).rows).toHaveLength(1000);
    for (const text of [
      valid + " ",
      valid.replace("2026-01-01", "2026-02-30"),
      valid.replace('"m0"', '"M1"'),
      "{",
      JSON.stringify({ asOf: "2026-01-01", rows: [...rows, { ...rows[0], model: "extra" }] }),
    ]) {
      writeFileSync(path, text);
      expect(() => readPrices(path)).toThrow("The model price table");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
