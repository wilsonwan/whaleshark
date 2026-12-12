import type { App } from "electron";
import { strict as assert } from "node:assert";

export function prepareResolver(
  app: Pick<App, "commandLine" | "configureHostResolver">,
  port: number,
) {
  assert(Number.isInteger(port) && port > 0 && port <= 65535);
  const cmd = app.commandLine;
  assert.equal(cmd.getSwitchValue("host-resolver-rules"), "MAP *.listener.test 127.0.0.1");
  assert(cmd.hasSwitch("allow-loopback-in-peer-connection"));
  assert(cmd.getSwitchValue("disable-features").split(",").includes("WebRtcHideLocalIpsWithMdns"));
  assert(cmd.hasSwitch("no-proxy-server"));
  assert(!cmd.hasSwitch("no-sandbox"));
  app.configureHostResolver({
    secureDnsMode: "secure",
    secureDnsServers: ["https://127.0.0.1:" + port + "/dns-query"],
  });
}
