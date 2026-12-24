import { expect, test } from "vite-plus/test";
import { missingLimit } from "../launch.ts";
import { wayLauncher, wayLimits } from "./launch.ts";

const good = {
  SystemCallArchitectures: "native",
  RestrictAddressFamilies: "AF_NETLINK AF_INET AF_UNIX AF_INET6",
  RestrictNamespaces: "yes",
  MemoryMax: "1073741824",
  MemorySwapMax: "0",
  TasksMax: "64",
};
const missing = (changes: object = {}) =>
  missingLimit(
    Object.entries({ ...good, ...changes })
      .map(([name, value]) => `${name}=${String(value)}\n`)
      .join(""),
    wayLimits,
  );

test("the program outside is taken only when its unit has every limit", () => {
  expect(missing()).toBeUndefined();
  for (const [name, value] of [
    ["RestrictAddressFamilies", ""],
    ["RestrictAddressFamilies", "~AF_PACKET"],
    ["RestrictAddressFamilies", `${good.RestrictAddressFamilies} AF_PACKET`],
    ["RestrictNamespaces", "no"],
    ["MemoryMax", "infinity"],
    ["MemorySwapMax", "infinity"],
    ["TasksMax", "4915"],
    ["SystemCallArchitectures", ""],
  ])
    expect(missing({ [name as string]: value })).toBe(name);
});

test("without a service manager it does not run", () => {
  expect(wayLauncher({ serviceManager: false, env: process.env }).problem()).toMatch(/systemd/);
});
