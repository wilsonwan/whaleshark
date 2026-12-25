import { expect, test } from "vite-plus/test";
import { atEachAddress } from "./courier.ts";

const [home, away] = ["192.0.2.1", "192.0.2.2"].map((address) => ({ address, port: 22 })) as [
  { address: string; port: number },
  { address: string; port: number },
];
const { signal } = new AbortController();

test("another computer at one address does not end the longer try at a slow one", async () => {
  const tries: [string, number][] = [];
  const reach = (slowSeconds: number) =>
    atEachAddress(
      { addresses: [home, away] },
      async ({ address }, seconds) => {
        tries.push([address, seconds]);
        if (address === home.address) return { state: "other-key" };
        return { state: seconds >= slowSeconds ? "taken" : "unreachable" };
      },
      signal,
    );
  expect(await reach(5)).toBe("taken");
  expect(tries).toEqual([
    [home.address, 3],
    [away.address, 3],
    [away.address, 10],
  ]);
  expect(await reach(60)).toBe("other-key");
});
