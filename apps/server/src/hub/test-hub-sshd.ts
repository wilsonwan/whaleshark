import { expect } from "vite-plus/test";
import { holder, sshd } from "../phones/test-phones-sshd.ts";
import { sshPortVariable, type KeyHolder } from "../phones/test-sshd.ts";
import { start } from "../test-session-server.ts";
import type { ProtocolClient } from "../test-support.ts";
import { hubAddressesLine, hubTakeLine } from "./program.ts";

/** What the program of a computer's key prints when the hub took its notices. */
export const takenText = () =>
  hubAddressesLine([{ address: "127.0.0.1", port: sshd.port }]) + hubTakeLine("taken");

export const startHub = (setup: Parameters<typeof start>[0] = "phones") =>
  start(setup, { [sshPortVariable]: String(sshd.port) });

export async function serverId(app: ProtocolClient): Promise<string> {
  const { entities } = await app.client.call("directory.subscribe", {});
  for (const entity of entities) if (entity.kind === "machine") return entity.data.serverId!;
  throw new Error("The directory has no machine");
}

let count = 0;
export const newStamp = () => ({ at: Date.now(), count: ++count, by: "test" });

export async function chooseHub(
  app: ProtocolClient,
  hub: string | null,
  stamp = newStamp(),
): Promise<void> {
  const { refused } = await app.client.call("savedSettings.put", {
    settings: [{ name: "hub.computer", value: hub, stamp }],
  });
  expect(refused).toEqual([]);
}

export const chooseItself = async (app: ProtocolClient) => chooseHub(app, await serverId(app));

export async function admit(app: ProtocolClient, computer: string, key: string, name = "Lamp") {
  const admitted = await app.client.call("hub.admit", { computer, name, key });
  if (admitted.state !== "admitted") throw new Error(JSON.stringify(admitted));
  return admitted;
}

/** Lets a computer in that has a key and no server. */
export async function admitHolder(app: ProtocolClient, computer: string): Promise<KeyHolder> {
  const member = holder();
  await admit(app, computer, Buffer.from(member.publicKey).toString("base64"));
  return member;
}

/** Joins another computer to the hub as an app does that is connected to both. */
export async function joinHub(
  hubApp: ProtocolClient,
  app: ProtocolClient,
  name?: string,
): Promise<string> {
  const [hub, computer] = [await serverId(hubApp), await serverId(app)];
  const { key } = await app.client.call("hub.key", { hub });
  const { user, addresses } = await admit(hubApp, computer, key, name);
  const [type, encoded] = sshd.hostKey.split(" ") as [string, string];
  await app.client.call("hub.join", { hub, user, addresses, hostKeys: [{ type, encoded }] });
  return computer;
}
