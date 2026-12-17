import { expect, test } from "vite-plus/test";
import { anvilId, forgeId, localSummary, sshSummary } from "../test/machines";
import { withDistinctNames } from "./distinct";

const names = (...machines: Parameters<typeof withDistinctNames>[0]) =>
  withDistinctNames(machines).map((machine) => machine.name);

test("equal names are followed by the address, ignoring case", () => {
  expect(
    names(
      localSummary(undefined, { name: "Studio" }),
      sshSummary(forgeId, "studio", undefined, { host: "forge.example", user: "ada", port: 22 }),
      sshSummary(anvilId, "STUDIO", undefined, { host: "anvil.example" }),
    ),
  ).toEqual(["Studio (this computer)", "studio (ada@forge.example:22)", "STUDIO (anvil.example)"]);
});

test("a name that is alone stays as it is", () => {
  expect(names(localSummary(), sshSummary(forgeId, "Forge"), sshSummary(anvilId, "Anvil"))).toEqual(
    ["This computer", "Forge", "Anvil"],
  );
});
