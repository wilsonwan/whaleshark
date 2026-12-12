import type { CommandLine } from "electron";
import { expect, test, vi } from "vite-plus/test";
import { prepareResolver } from "./page-test-resolver";

const switches = {
  "host-resolver-rules": "MAP *.listener.test 127.0.0.1",
  "allow-loopback-in-peer-connection": "",
  "disable-features": "WebRtcHideLocalIpsWithMdns",
  "no-proxy-server": "",
};
function setup(flags: Record<string, string>) {
  return {
    commandLine: {
      getSwitchValue: (name: string) => flags[name] ?? "",
      hasSwitch: (name: string) => Object.hasOwn(flags, name),
    } as CommandLine,
    configureHostResolver: vi.fn(),
  };
}
test.each(Object.keys(switches))("cannot run without %s", (name) => {
  const flags: Record<string, string> = { ...switches };
  delete flags[name];
  expect(() => prepareResolver(setup(flags), 1234)).toThrow();
});
test("only the test resolver is used, with no fallback", () => {
  const app = setup(switches);
  prepareResolver(app, 1234);
  expect(app.configureHostResolver).toHaveBeenCalledExactlyOnceWith({
    secureDnsMode: "secure",
    secureDnsServers: ["https://127.0.0.1:1234/dns-query"],
  });
  expect(() => prepareResolver(app, 0)).toThrow();
  expect(() => prepareResolver(setup({ ...switches, "no-sandbox": "" }), 1234)).toThrow();
  app.configureHostResolver.mockImplementation(() => {
    throw new Error("resolver unavailable");
  });
  expect(() => prepareResolver(app, 1234)).toThrow("resolver unavailable");
});
