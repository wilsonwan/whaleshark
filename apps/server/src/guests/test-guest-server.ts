import type { Result } from "@whaleshark/protocol";
import { afterEach, expect } from "vite-plus/test";
import type { ProtocolClient } from "../test-support.ts";
import { TestGuest } from "./test-guest.ts";

const guests: TestGuest[] = [];

export function closeBrowsersAfterEach(): void {
  afterEach(() => {
    for (const guest of guests.splice(0)) guest.close();
  });
}

let stamps = 0;
export async function chooseHub(client: ProtocolClient, value: string | null): Promise<void> {
  const stamp = { at: Date.now(), count: ++stamps, by: "test" };
  const { refused } = await client.client.call("savedSettings.put", {
    settings: [{ name: "hub.computer", value, stamp }],
  });
  expect(refused).toEqual([]);
}

export async function becomeHub(client: ProtocolClient): Promise<void> {
  const { entities } = await client.client.call("directory.subscribe", {});
  const machine = entities.find((entity) => entity.kind === "machine");
  await chooseHub(client, machine?.data.serverId ?? null);
  await client.client.call("guests.switch", { on: true });
}

export function browser({ address }: Result<"guests.make">) {
  const { port, hash } = new URL(address);
  const [id = "", secret = ""] = hash.slice(1).split(".");
  const guest = new TestGuest(Number(port));
  guests.push(guest);
  return { guest, id, secret };
}
