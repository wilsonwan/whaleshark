import { afterEach, beforeEach } from "vite-plus/test";
import { home } from "../test-session-server.ts";
import type { ProtocolClient } from "../test-support.ts";
import { admit, serverId } from "./test-hub-sshd.ts";
import { TailscaleSsh } from "./test-tailscale-ssh.ts";

/** The stand-in of the running test, for the home folder of the hub. */
export let tailscale: TailscaleSsh;

export function registerTailscaleHooks(): void {
  beforeEach(async () => void (tailscale = await TailscaleSsh.start(home)));
  afterEach(() => tailscale.stop());
}

/** Joins a computer to the hub that finds it only behind Tailscale SSH, at one of these ports. */
export async function joinAt(
  hubApp: ProtocolClient,
  app: ProtocolClient,
  ports: readonly number[],
  name = "Lamp",
): Promise<string> {
  const [hub, computer] = [await serverId(hubApp), await serverId(app)];
  const { key } = await app.client.call("hub.key", { hub });
  const { user } = await admit(hubApp, computer, key, name);
  const [type = "", encoded = ""] = tailscale.hostKey.split(" ");
  await app.client.call("hub.join", {
    hub,
    user,
    addresses: ports.map((port) => ({ address: "127.0.0.1", port })),
    hostKeys: [{ type, encoded }],
  });
  return computer;
}
