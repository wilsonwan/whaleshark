import { expect, test } from "vite-plus/test";
import { quoteExecArgument, quoteExecutable, unitText, unusableExecutable } from "./unit.ts";

const checkout = String.raw`/home/user/my "odd" \ 50% $HOME/whaleshark`;
const text = unitText({
  nodePath: "/opt/node $v 26%/bin/node",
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

test("the ExecStart line escapes the executable and the entry by systemd's rules", () => {
  // systemd takes the executable literally apart from specifiers, so only % is escaped there.
  // The entry is an argument: a quote and a backslash are escaped, and so are % and $.
  expect(text).toContain(
    String.raw`ExecStart="/opt/node $v 26%%/bin/node" --disable-sigusr1 "/home/user/my \"odd\" \\ 50%% $$HOME/whaleshark/apps/server/src/main.ts" run` +
      "\n",
  );
});

test("control characters are written as hexadecimal escapes", () => {
  expect(quoteExecArgument("a\nb\tc")).toBe(String.raw`"a\x0ab\x09c"`);
});

test("the unit restarts after any exit but 0, 2, 5, 6 and 7, without a start limit", () => {
  const service = directives("Service");
  // on-failure restarts after every code but 0, and after a signal other than a clean stop's.
  expect(service.get("Restart")).toBe("on-failure");
  const prevented = (service.get("RestartPreventExitStatus") ?? "").split(" ").map(Number);
  expect(prevented.sort((a, b) => a - b)).toEqual([2, 5, 6, 7]);
  for (const code of [1, 3, 4]) expect(prevented).not.toContain(code);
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

test("the service signals the server first and allows a two-minute checkout to finish", () => {
  const service = directives("Service");
  expect(service.get("KillMode")).toBe("mixed");
  expect(Number(service.get("TimeoutStopSec"))).toBeGreaterThan(120);
});

test("a child of the server that is killed for memory does not stop the service", () => {
  expect(directives("Service").get("OOMPolicy")).toBe("continue");
});

test("the unit uses only directives that systemd 240 has, or ignores with a warning", () => {
  const ignoredBefore243 = "OOMPolicy";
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
    "KillMode",
    "TimeoutStopSec",
    "SyslogIdentifier",
    "WantedBy",
    ignoredBefore243,
  ]);
  for (const section of ["Unit", "Service", "Install"]) {
    for (const name of directives(section).keys()) expect(known).toContain(name);
  }
});

test("an executable path with a quote, a backslash or a control character is refused", () => {
  expect(unusableExecutable("/opt/node $v 26%/bin/node")).toBeUndefined();
  expect(unusableExecutable('/opt/"node"/bin/node')).toMatch(/a double quote/);
  expect(unusableExecutable(String.raw`/opt/no\de/bin/node`)).toMatch(/a backslash/);
  expect(unusableExecutable("/opt/no\nde/bin/node")).toMatch(/a control character/);
  expect(() => quoteExecutable('/opt/"node"/bin/node')).toThrow(/a double quote/);
});
