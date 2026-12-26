import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HubState } from "@whaleshark/protocol";
import { afterEach, expect } from "vite-plus/test";
import { holder } from "../phones/test-phones-sshd.ts";
import { sshPortVariable, TestSshd } from "../phones/test-sshd.ts";
import { root, socketPath } from "../test-session-server.ts";
import { connectProtocolClient, startTestServer, type ProtocolClient } from "../test-support.ts";
import { chooseHub, joinHub, serverId } from "./test-hub-sshd.ts";
import { throughHub } from "./test-reach.ts";

export const slow = { timeout: 20_000 };
const ends: (() => unknown)[] = [];

export function registerReachHooks(): void {
  afterEach(async () => {
    for (const end of ends.splice(0).reverse()) await end();
  });
}

export const state = ({ client }: ProtocolClient): Promise<HubState> =>
  client.call("hub.subscribe", {});

/** A computer with its own server and its own SSH server, which joined the hub. */
export async function joined(
  hubApp: ProtocolClient,
  name: string,
  joins = joinHub,
  { setup = "phones", env = {} }: { setup?: string; env?: NodeJS.ProcessEnv } = {},
) {
  const home = join(root, `${name}-home`);
  const data = join(root, `${name}-data`);
  mkdirSync(join(home, ".ssh"), { recursive: true, mode: 0o700 });
  const own = await TestSshd.start(root, home);
  ends.push(() => own.stop());
  const device = holder(undefined, own);
  const keys = join(home, ".ssh/authorized_keys");
  writeFileSync(keys, `restrict,pty ssh-ed25519 ${device.sshKey}\n`, { mode: 0o600 });
  async function launch() {
    const server = startTestServer(setup, ["run", "--data-dir", data], {
      env: { ...env, HOME: home, [sshPortVariable]: String(own.port) },
    });
    await server.waitForLog(/^Listening on /m);
    const app = await connectProtocolClient(join(data, "server.sock"));
    ends.push(() => app.close());
    return { server, app };
  }
  const { server, app } = await launch();
  const hub = await serverId(hubApp);
  await chooseHub(app, hub);
  const computer = await joins(hubApp, app, name);
  await app.client.call("hub.reach", { hub, on: true });
  return { app, computer, own, device, home, server, data, launch };
}

export async function reachable(app: ProtocolClient, ...computers: string[]): Promise<void> {
  await expect
    .poll(async () => (await state(app)).reach?.computers.toSorted(), slow)
    .toEqual(computers.toSorted());
}

export const through = async (computer: string) => {
  const way = await throughHub(join(root, `w${ends.length}.sock`), socketPath, computer);
  ends.push(way.close);
  return way;
};
