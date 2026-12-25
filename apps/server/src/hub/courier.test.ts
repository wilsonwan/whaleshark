import { expect, test } from "vite-plus/test";
import { atEachAddress } from "./courier.ts";
import { hubAddressesLine, hubTakeLine, readHubAddresses, readHubTakeLine } from "./program.ts";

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
  expect(await reach(5)).toEqual({ state: "taken", mayPass: false });
  expect(tries).toEqual([
    [home.address, 3],
    [away.address, 3],
    [away.address, 10],
  ]);
  expect(await reach(60)).toEqual({ state: "other-key", mayPass: true });
});

test("only other computers answered: a longer wait helps nothing", async () => {
  const keys = async () => ({ state: "other-key" });
  expect(await atEachAddress({ addresses: [home, away] }, keys, signal)).toEqual({
    state: "other-key",
    mayPass: false,
  });
});

test("the addresses of the hub stand before its word, and rubbish there is no address", () => {
  const both = hubAddressesLine([home, away]) + hubTakeLine("taken");
  expect(readHubAddresses(both)).toEqual([home, away]);
  expect(readHubTakeLine(both)).toBe("taken");
  expect(readHubAddresses(hubTakeLine("taken"))).toBeUndefined();
  for (const told of ["[", "[1]", '[{"address":"a b","port":22}]', '[{"address":"10.0.0.1"}]'])
    expect(readHubAddresses(`WHALESHARK-HUB-AT 1 ${told}\n`)).toBeUndefined();
});
