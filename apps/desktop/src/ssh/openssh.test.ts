import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { sshLinks } from "./link";
import { OpenSshGate, checkOpenSsh, opensshMissingMessage } from "./openssh";
import { setStandIn, standInCalls, writeStandInSsh } from "./stand-in";
import { entry, isAlive, temporaryFolder, until } from "./test-support";

let root: string;
let remove: () => Promise<void>;
let bin: string;
let env: NodeJS.ProcessEnv;
beforeEach(async () => {
  ({ path: root, remove } = await temporaryFolder());
  bin = writeStandInSsh(join(root, "bin"));
  env = { PATH: `${bin}:/usr/bin:/bin` };
});
afterEach(() => remove());

const versionIs = (version: string) => setStandIn(bin, { version });
const wanted = "Whaleshark needs OpenSSH 8.4 or newer. This computer has";

describe("the OpenSSH check", () => {
  test("no ssh on the PATH", async () => {
    const empty = join(root, "empty");
    mkdirSync(empty);
    expect(await checkOpenSsh({ PATH: empty })).toEqual({
      ok: false,
      message: opensshMissingMessage,
    });
    expect(opensshMissingMessage).toBe(
      "The ssh program was not found. Install OpenSSH 8.4 or newer.",
    );
  });

  test.each([
    ["8.3", "OpenSSH_8.3p1 Ubuntu-1ubuntu0.1, OpenSSL 1.1.1f  31 Mar 2020\n", false],
    ["8.4", "OpenSSH_8.4p1, OpenSSL 1.1.1k  25 Mar 2021\n", true],
    ["9.9", "OpenSSH_9.9p1, OpenSSL 3.4.0 11 Feb 2025\n", true],
    ["8.10", "OpenSSH_8.10p1\n", true],
    ["7.9", "OpenSSH_7.9p1\n", false],
    ["10.0", "OpenSSH_10.0p2\n", true],
    ["an unrecognised line", "Dropbear v2022.83\n", false],
    ["no minor", "OpenSSH_8", false],
    ["wrong format", "openssh 9.9", false],
    ["nothing", "", false],
  ])("%s", async (_name, version, ok) => {
    versionIs(version);
    const result = await checkOpenSsh(env);
    expect(result.ok).toBe(ok);
    if (!ok) {
      const first = version.split("\n")[0];
      expect(result).toEqual({
        ok: false,
        message: `${wanted} ${first === "" ? "no version to report" : first}.`,
      });
    }
    expect(standInCalls(bin).map((call) => call.args)).toEqual([["-V"]]);
  });

  test("checking SSH again recognises an OpenSSH upgrade without reconnecting", async () => {
    versionIs("OpenSSH_8.3");
    const links = sshLinks({ app: { name: "t", version: "0" }, env, log: () => {} });
    expect(await links.check!(entry, "ssh")).toMatchObject({
      outcome: "failed",
      detail: expect.stringContaining("OpenSSH_8.3"),
    });
    versionIs("OpenSSH_9.5");
    expect(await links.check!(entry, "ssh")).toMatchObject({ outcome: "passed" });
  });

  test("ends an ssh -V that never answers after 5 seconds, and retries from scratch", async () => {
    setStandIn(bin, { queriesHang: true });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let result: unknown;
      const gate = new OpenSshGate(env);
      const pending = gate.current().then((value) => (result = value));
      await until(() => standInCalls(bin).length === 1, "the ssh to have started");
      await vi.advanceTimersByTimeAsync(4999);
      expect(result).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(result).toEqual({
        ok: false,
        message: "Checking the ssh program took too long. Press Try again.",
      });
      versionIs("OpenSSH_9.5");
      expect(await gate.refresh()).toEqual({ ok: true });
    } finally {
      vi.useRealTimers();
    }
    const pid = standInCalls(bin)[0]!.pid;
    await until(() => !isAlive(pid), "the ssh to be ended");
  });
});
