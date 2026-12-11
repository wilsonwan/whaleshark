import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { describeMachine } from "./describe";
import { setStandIn, standInCalls, writeStandInSsh } from "./stand-in";
import {
  describeMaxBytes,
  isTailnetHost,
  parseConfigView,
  tailnetHint,
  tailscaleAddressMessage,
  tailscaleMaxBytes,
  tailscaleOffMessage,
} from "./tailnet";
import { temporaryFolder } from "./test-support";

let root: string;
let remove: () => Promise<void>;
let bin: string;
let env: NodeJS.ProcessEnv;
beforeEach(async () => {
  ({ path: root, remove } = await temporaryFolder());
  bin = writeStandInSsh(join(root, "bin"));
  env = { PATH: bin };
});
afterEach(() => remove());

/** A stand-in `tailscale` that prints a file. */
function tailscale(text: string) {
  writeFileSync(join(root, "status.json"), text);
  const program = join(bin, "tailscale");
  writeFileSync(
    program,
    `#!/bin/sh\necho "$@" > ${join(root, "tailscale-args")}\n/bin/cat ${join(root, "status.json")}\n`,
  );
  chmodSync(program, 0o755);
}

const status = (BackendState: string) => JSON.stringify({ Version: "1", BackendState });

describe("tailnet addresses", () => {
  test.each([
    "100.64.0.0",
    "100.64.0.1",
    "100.100.100.100",
    "100.127.255.255",
    "fd7a:115c:a1e0::1",
    "FD7A:115C:A1E0:ab12:0:0:0:1",
    "[fd7a:115c:a1e0::1]",
    "fd7a:115c:a1e0:0:0:0:0:0",
    "laptop.tail1234.ts.net",
    "Laptop.Tail1234.TS.NET",
    "laptop.tail1234.ts.net.",
  ])("%s is one", (host) => expect(isTailnetHost(host)).toBe(true));

  test.each([
    "100.63.255.255",
    "100.128.0.0",
    "101.64.0.1",
    "10.0.0.1",
    "fd7a:115c:a1e1::1",
    "fd7a:115d:a1e0::1",
    "fd7b:115c:a1e0::1",
    "fe80::1",
    "::1",
    "ts.net",
    "box.ts.net.example.com",
    "box.example.test",
    "mybox",
  ])("%s is not", (host) => expect(isTailnetHost(host)).toBe(false));

  test("reads user, hostname and port from ssh -G", () => {
    expect(parseConfigView("user a\nhostname 1.2.3.4\nport 2222\nport 3\nhostname x\n")).toEqual({
      user: "a",
      hostname: "1.2.3.4",
      port: 2222,
    });
    expect(parseConfigView("port x1\n")).toEqual({});
  });
});

describe("the tailnet hint", () => {
  const target = { host: "laptop.tail1234.ts.net" };

  test("is not given for a host that is not on a tailnet, after asking ssh -G once", async () => {
    tailscale(status("Running"));
    setStandIn(bin, { config: "user u\nhostname plain.example.test\nport 22\n" });
    expect(await tailnetHint({ host: "alias" }, { env })).toBeUndefined();
    const calls = standInCalls(bin).map((call) => call.args);
    expect(calls).toEqual([["-G", "--", "alias"]]);
  });

  test("looks at the host name ssh -G reports for an alias", async () => {
    tailscale(status("Running"));
    setStandIn(bin, { config: "user u\nhostname 100.101.102.103\nport 22\n" });
    expect(await tailnetHint({ host: "alias", port: 2200, user: "alice" }, { env })).toBe(
      tailscaleAddressMessage("alias"),
    );
    expect(standInCalls(bin)[0]?.args).toEqual(["-G", "-p", "2200", "-l", "alice", "--", "alias"]);
  });

  test("a tailnet host as entered needs no ssh -G", async () => {
    tailscale(status("Running"));
    await tailnetHint(target, { env });
    expect(standInCalls(bin)).toEqual([]);
  });

  test("says Tailscale is off when it is Stopped or NeedsLogin", async () => {
    for (const state of ["Stopped", "NeedsLogin"]) {
      tailscale(status(state));
      expect(await tailnetHint(target, { env })).toBe(tailscaleOffMessage);
    }
    expect(tailscaleOffMessage).toBe(
      "Tailscale is off on this computer. Turn it on and try again.",
    );
  });

  test("names the address for any other state, or output it cannot read", async () => {
    const message =
      "laptop.tail1234.ts.net is a Tailscale address. Check that Tailscale is on for both machines.";
    for (const text of [status("Running"), status("Starting"), "not json", "", "{}"]) {
      tailscale(text);
      expect(await tailnetHint(target, { env })).toBe(message);
    }
  });

  test("without a tailscale program gives the address message", async () => {
    expect(await tailnetHint({ host: "100.64.1.1" }, { env })).toBe(
      "100.64.1.1 is a Tailscale address. Check that Tailscale is on for both machines.",
    );
  });

  test("runs tailscale status --json", async () => {
    tailscale(status("Running"));
    await tailnetHint(target, { env });
    expect(
      await import("node:fs").then((fs) => fs.readFileSync(join(root, "tailscale-args"), "utf8")),
    ).toBe("status --json\n");
  });

  test("reads at most 1 MiB of tailscale's output", async () => {
    expect(tailscaleMaxBytes).toBe(1024 * 1024);
    const padding = (size: number) => JSON.stringify({ Pad: "x".repeat(size) });
    tailscale(`${padding(tailscaleMaxBytes - 4096)}\n{"BackendState":"Stopped"}`);
    expect(await tailnetHint(target, { env })).toBe(tailscaleOffMessage);
    tailscale(`${padding(tailscaleMaxBytes + 4096)}\n{"BackendState":"Stopped"}`);
    expect(await tailnetHint(target, { env })).toContain("is a Tailscale address");
  });

  test("asks ssh about an IPv6 address without its brackets", async () => {
    await tailnetHint({ host: "[2001:db8::1]" }, { env });
    expect(standInCalls(bin).map((call) => call.args)).toEqual([["-G", "--", "2001:db8::1"]]);
  });

  test("reads at most 64 KiB of ssh -G's output", async () => {
    expect(describeMaxBytes).toBe(64 * 1024);
    setStandIn(bin, { config: `identityfile ${"x".repeat(60_000)}\nhostname 100.64.0.9\n` });
    expect(await tailnetHint({ host: "alias" }, { env })).toContain("Tailscale address");
    setStandIn(bin, { config: `identityfile ${"x".repeat(70_000)}\nhostname 100.64.0.9\n` });
    expect(await tailnetHint({ host: "alias" }, { env })).toBeUndefined();
  });
});

describe("the time limits", () => {
  test("ssh -G that never answers is ended after 5 seconds", async () => {
    setStandIn(bin, { queriesHang: true });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let result: unknown;
      const pending = describeMachine({ host: "alias" }, { env }).then((value) => (result = value));
      await vi.advanceTimersByTimeAsync(4999);
      expect(result).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(result).toEqual({ error: "The SSH configuration for this host could not be read." });
    } finally {
      vi.useRealTimers();
    }
  });

  test("tailscale that never answers is ended after 5 seconds, and the address message is given", async () => {
    const program = join(bin, "tailscale");
    writeFileSync(program, "#!/bin/sh\nexec /bin/sleep 1000\n");
    chmodSync(program, 0o755);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let result: unknown;
      const pending = tailnetHint({ host: "100.64.0.1" }, { env }).then(
        (value) => (result = value),
      );
      await vi.advanceTimersByTimeAsync(4999);
      expect(result).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(result).toBe(tailscaleAddressMessage("100.64.0.1"));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("describing a machine", () => {
  test("gives the user, host name and port ssh -G reports", async () => {
    setStandIn(bin, { config: "user alice\nhostname 10.1.2.3\nport 2222\n" });
    expect(await describeMachine({ host: "alias" }, { env })).toEqual({
      user: "alice",
      hostname: "10.1.2.3",
      port: 2222,
    });
  });

  test("gives an error when ssh is missing or says nothing useful", async () => {
    expect(await describeMachine({ host: "alias" }, { env: { PATH: root } })).toEqual({
      error: "The ssh program was not found. Install OpenSSH 8.4 or newer.",
    });
    setStandIn(bin, { config: "" });
    expect(await describeMachine({ host: "alias" }, { env })).toEqual({
      error: "The SSH configuration for this host could not be read.",
    });
  });
});
