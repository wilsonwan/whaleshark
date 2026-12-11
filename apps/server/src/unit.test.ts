import { expect, test } from "vite-plus/test";
import { quoteExecWord, unitText } from "./unit.ts";

const checkout = String.raw`/home/user/my "odd" \ 50% $HOME/whaleshark`;
const text = unitText({
  nodePath: "/opt/node 26/bin/node",
  entryPath: `${checkout}/apps/server/src/main.ts`,
});

function directives(section: string): Map<string, string> {
  const body = text.split(`[${section}]\n`)[1]?.split("\n[")[0] ?? "";
  return new Map(
    body
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
}

test("the ExecStart line escapes a space, a quote, a backslash, % and $ by systemd's rules", () => {
  expect(text).toContain(
    String.raw`ExecStart="/opt/node 26/bin/node" --disable-sigusr1 "/home/user/my \"odd\" \\ 50%% $$HOME/whaleshark/apps/server/src/main.ts" run` +
      "\n",
  );
});

test("control characters are written as hexadecimal escapes", () => {
  expect(quoteExecWord("a\nb\tc")).toBe(String.raw`"a\x0ab\x09c"`);
});

test("the unit restarts after any exit but 0 and 2, without a start limit", () => {
  const service = directives("Service");
  expect(service.get("Restart")).toBe("on-failure");
  expect(service.get("RestartPreventExitStatus")).toBe("2");
  expect(Number(service.get("RestartSec"))).toBeLessThan(5);
  expect(directives("Unit").get("StartLimitIntervalSec")).toBe("0");
});

test("the unit starts with the user's service manager, stops with SIGTERM and tags its log", () => {
  expect(directives("Install").get("WantedBy")).toBe("default.target");
  const service = directives("Service");
  expect(service.get("KillSignal")).toBe("SIGTERM");
  expect(service.get("SyslogIdentifier")).toBe("whaleshark-server");
  expect(service.get("ExecStart")).toMatch(/ --disable-sigusr1 .* run$/);
});

test("the unit uses only directives that systemd 240 has", () => {
  const known = new Set([
    "Description",
    "StartLimitIntervalSec",
    "Type",
    "ExecStart",
    "WorkingDirectory",
    "Restart",
    "RestartSec",
    "RestartPreventExitStatus",
    "KillSignal",
    "TimeoutStopSec",
    "SyslogIdentifier",
    "WantedBy",
  ]);
  for (const section of ["Unit", "Service", "Install"]) {
    for (const name of directives(section).keys()) expect(known).toContain(name);
  }
});
