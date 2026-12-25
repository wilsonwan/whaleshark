import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ComputerLinks, Params } from "@whaleshark/protocol";
import { expect } from "vite-plus/test";
import { chooseItself, serverId } from "../hub/test-hub-sshd.ts";
import { joined, slow } from "../hub/test-reach-sshd.ts";
import { connect } from "../test-session-server.ts";
import type { ProtocolClient } from "../test-support.ts";

export type Joined = Awaited<ReturnType<typeof joined>>;

export const linksOf = ({ app }: Pick<Joined, "app">): Promise<ComputerLinks> =>
  app.client.call("computerLinks.subscribe", {});

export const linkKeys = ({ home }: Joined) =>
  readFileSync(join(home, ".ssh/authorized_keys"), "utf8")
    .split("\n")
    .filter((line) => line.includes("whaleshark-link-"));

export async function lineOpens(asks: Joined, takes: Joined): Promise<void> {
  await expect
    .poll(
      async () =>
        (await linksOf(asks)).to.find(({ computer }) => computer === takes.computer)?.state,
      slow,
    )
    .toBe("open");
}

/** The hub, two computers that joined it, and the hub's id. */
export async function threeComputers(how?: Parameters<typeof joined>[3]) {
  const app = await connect();
  await chooseItself(app);
  const hub = await serverId(app);
  await app.client.call("hub.reach", { hub, on: true });
  const [lamp, desk] = [
    await joined(app, "lamp", undefined, how),
    await joined(app, "desk", undefined, how),
  ];
  return { app, hub, lamp, desk };
}

export const press = (
  { app }: { app: ProtocolClient },
  hub: string,
  switches: Omit<Params<"computerLinks.switch">, "hub">,
) => app.client.call("computerLinks.switch", { hub, ...switches });

interface LinkOptions {
  /** Leaves only the way through the hub. */
  isFar?: boolean;
  hostKey?: string;
}

export async function admitTo(asks: Joined, takes: Joined, hub: string) {
  const { key } = await asks.app.client.call("computerLinks.key", {
    hub,
    computer: takes.computer,
  });
  return takes.app.client.call("computerLinks.admit", {
    hub,
    computer: asks.computer,
    name: "Asks",
    key,
  });
}

/** Links two computers as an app does that is connected to both. */
export async function linkTo(
  asks: Joined,
  takes: Joined,
  hub: string,
  { isFar = false, hostKey = takes.own.hostKey }: LinkOptions = {},
): Promise<void> {
  const admitted = await admitTo(asks, takes, hub);
  if (admitted.state !== "admitted") throw new Error(JSON.stringify(admitted));
  const [type = "", encoded = ""] = hostKey.split(" ");
  await asks.app.client.call("computerLinks.join", {
    hub,
    computer: takes.computer,
    name: "Takes",
    user: admitted.user,
    addresses: isFar ? [] : admitted.addresses,
    hostKeys: [{ type, encoded }],
  });
}
