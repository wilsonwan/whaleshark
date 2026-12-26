import { expect, test } from "vite-plus/test";
import { chooseHub, serverId } from "../hub/test-hub-sshd.ts";
import { connect, start, useSessionServers } from "../test-session-server.ts";

useSessionServers();

test.each(["here", "away"])(
  "a subscriber hears the first hub choice %s and its removal",
  { timeout: 30000 },
  async (where) => {
    await start("phones");
    const app = await connect();
    const hub = where === "here" ? await serverId(app) : "11111111-0000-4000-8000-000000000000";
    expect((await app.client.call("computerLinks.subscribe", {})).hub).toBeNull();
    for (const id of [hub, null]) {
      const from = app.events.length;
      await chooseHub(app, id);
      await app.client.call("ping", {});
      expect(app.events.slice(from)).toContainEqual(
        expect.objectContaining({
          name: "computerLinks.changed",
          data: expect.objectContaining({ hub: id }),
        }),
      );
    }
  },
);
