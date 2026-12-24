import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { HubState, KeptHubNotice } from "@whaleshark/protocol";
import { afterEach } from "vite-plus/test";
import { root } from "../test-session-server.ts";
import {
  connectProtocolClient,
  startTestServer,
  type ProtocolClient,
  type ServerProcess,
} from "../test-support.ts";

const others: ProtocolClient[] = [];

export function registerOtherHooks(): void {
  afterEach(() => {
    for (const one of others.splice(0)) one.close();
  });
}

/** A second computer, with a data folder and a home folder of its own. */
export async function startOther(): Promise<{
  server: ServerProcess;
  data: string;
  app: ProtocolClient;
}> {
  const data = join(root, "other-data");
  const otherHome = join(root, "other-home");
  mkdirSync(otherHome, { recursive: true, mode: 0o700 });
  const server = startTestServer("sessions", ["run", "--data-dir", data], {
    env: { HOME: otherHome, WHALESHARK_FAKE_PACED: "0", WHALESHARK_TERMINAL_HOST: "detached" },
  });
  await server.waitForLog(/^Listening on /m);
  const app = await connectProtocolClient(join(data, "server.sock"));
  others.push(app);
  return { server, data, app };
}

export const link = async (app: ProtocolClient): Promise<HubState["link"]> =>
  (await app.client.call("hub.subscribe", {})).link;

export const isChange = ({ notice }: KeptHubNotice) => "change" in notice;
/** What sessions told, without the notices that the hub was chosen. */
export const received = (phone: ProtocolClient): KeptHubNotice[] =>
  phone.events
    .flatMap((event) => (event.name === "hub.notices" ? event.data.notices : []))
    .filter((one) => !isChange(one));
