import { expect, test } from "vite-plus/test";
import { readModel } from "./codex-models.ts";

test("offers Fast only when Codex advertises a matching service tier", () => {
  const model = { model: "example", serviceTiers: [{ id: "priority", name: "Fast" }] };
  expect(readModel(model)).toMatchObject({ fastTier: "priority", listed: { fast: true } });
  expect(readModel({ model: "example", additionalSpeedTiers: ["fast"] })?.fastTier).toBe("fast");
  expect(
    readModel({ model: "example", serviceTiers: [{ id: "other" }] })?.listed.fast,
  ).toBeUndefined();
});
