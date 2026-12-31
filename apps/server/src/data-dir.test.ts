import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { prepareDataDir, type DataDirSystem } from "./data-dir.ts";
import { exitCode } from "./exit.ts";

const path = "D:\\A folder\\O'Brien & $(echo hi); [data] %TEMP%!";
const sid = "S-1-5-21-11-22-33-1001";
const other = "S-1-5-32-544";
const grant = { sid, allow: true, fullControl: true, flags: 3 };
const folder = { kind: "folder", sid, owner: sid, protected: true, rules: [grant] };
const missing = JSON.stringify({ kind: "missing" });

function system(platform: NodeJS.Platform) {
  return {
    platform,
    getuid: vi.fn(() => process.getuid?.()),
    windows: {
      read: vi.fn(async (_path: string) => JSON.stringify(folder)),
      create: vi.fn(async (_path: string) => {}),
      realpath: vi.fn((path: string) => path),
    },
  };
}

async function refused(path: string, system: DataDirSystem, reason: RegExp) {
  const result = prepareDataDir(path, system);
  await expect(result).rejects.toMatchObject({
    name: "ExitError",
    exitCode: exitCode.unusable,
    message: expect.stringContaining(path),
  });
  await expect(result).rejects.toThrow(reason);
}

describe("win32", () => {
  test("creates once, checks the new folder immediately and checks again on restart", async () => {
    const host = system("win32");
    const { read, create, realpath } = host.windows;
    const real = "D:\\Real folder\\Data";
    realpath.mockReturnValue(real);
    read.mockResolvedValueOnce(missing);
    const expected = { path: real, identity: { kind: "windows", sid } };
    expect(await prepareDataDir(path, host)).toEqual(expected);
    expect(read.mock.calls).toEqual([[path], [path]]);
    expect(read.mock.invocationCallOrder[0]).toBeLessThan(create.mock.invocationCallOrder[0]);
    expect(create.mock.invocationCallOrder[0]).toBeLessThan(read.mock.invocationCallOrder[1]);
    expect(await prepareDataDir(path, host)).toEqual(expected);
    expect(read.mock.calls).toEqual([[path], [path], [path]]);
    read.mockResolvedValueOnce(JSON.stringify({ ...folder, owner: other }));
    await refused(path, host, /belongs to another account/);
    expect(create).toHaveBeenCalledExactlyOnceWith(path);
    expect(host.getuid).not.toHaveBeenCalled();
  });

  test.each([
    { change: { owner: other }, reason: /belongs to another account/ },
    { change: { protected: false }, reason: /inherits permissions/ },
    { change: { rules: [{ ...grant, sid: other }] }, reason: /other accounts/ },
    { change: { rules: [grant, { ...grant, sid: other }] }, reason: /other accounts/ },
    { change: { rules: [] }, reason: /full control/ },
    { change: { rules: [{ ...grant, allow: false }] }, reason: /full control/ },
    { change: { rules: [{ ...grant, fullControl: false }] }, reason: /full control/ },
    ...[0, 1, 2, 7, 11, 19].map((flags) => ({
      change: { rules: [{ ...grant, flags }] },
      reason: /full control/,
    })),
  ])("refuses an existing folder with $change and leaves it alone", async ({ change, reason }) => {
    const host = system("win32");
    host.windows.read.mockResolvedValue(JSON.stringify({ ...folder, ...change }));
    await refused(path, host, reason);
    expect(host.windows.create).not.toHaveBeenCalled();
    expect(host.getuid).not.toHaveBeenCalled();
  });

  test.each([
    "",
    "not JSON",
    "{}",
    JSON.stringify({ ...folder, owner: null }),
    JSON.stringify({ ...folder, sid: "user", owner: "user" }),
    JSON.stringify({ ...folder, protected: "true" }),
    JSON.stringify({ ...folder, rules: [{ sid, allow: true, fullControl: true }] }),
  ])("refuses malformed evidence %s", async (output) => {
    const host = system("win32");
    host.windows.read.mockResolvedValue(output);
    await refused(path, host, /Cannot check/);
    expect(host.windows.create).not.toHaveBeenCalled();
  });

  test("a second grant to the same account also fails read-back", async () => {
    const host = system("win32");
    host.windows.read
      .mockResolvedValueOnce(missing)
      .mockResolvedValueOnce(JSON.stringify({ ...folder, rules: [grant, grant] }));
    await refused(path, host, /only this account/);
    expect(host.windows.create).toHaveBeenCalledExactlyOnceWith(path);
    expect(host.windows.realpath).not.toHaveBeenCalled();
  });

  test("a failed check cannot trigger creation", async () => {
    const host = system("win32");
    host.windows.read.mockRejectedValue(new Error("timeout"));
    await refused(path, host, /Cannot check/);
    expect(host.windows.create).not.toHaveBeenCalled();
  });

  test("reports a failed write and never retries it", async () => {
    const host = system("win32");
    host.windows.read.mockResolvedValueOnce(missing);
    host.windows.create.mockRejectedValue(new Error("failed"));
    await refused(path, host, /could not be created with private permissions/);
    expect(host.windows.create).toHaveBeenCalledExactlyOnceWith(path);
  });

  test.each([
    { output: JSON.stringify({ ...folder, protected: false }), reason: /inherits permissions/ },
    { output: missing, reason: /could not be found/ },
    { output: "", reason: /Cannot check/ },
    { output: undefined, reason: /Cannot check/ },
  ])("does not trust a successful write followed by $output", async ({ output, reason }) => {
    const host = system("win32");
    host.windows.read.mockResolvedValueOnce(missing);
    if (output === undefined) host.windows.read.mockRejectedValueOnce(new Error("failed"));
    else host.windows.read.mockResolvedValueOnce(output);
    await refused(path, host, reason);
    expect(host.windows.create).toHaveBeenCalledExactlyOnceWith(path);
    expect(host.windows.read).toHaveBeenCalledTimes(2);
  });

  test.each(["\\\\server\\share\\folder", "\\\\?\\UNC\\server\\share", "//server/share"])(
    "refuses %s before looking at the folder",
    async (network) => {
      const host = system("win32");
      await refused(network, host, /cannot be used/);
      expect(host.windows.read).not.toHaveBeenCalled();
      expect(host.windows.create).not.toHaveBeenCalled();
      expect(host.windows.realpath).not.toHaveBeenCalled();
    },
  );

  test("refuses a drive path that resolves to a network share", async () => {
    const host = system("win32");
    host.windows.realpath.mockReturnValue("\\\\server\\share\\data");
    await refused(path, host, /network paths/);
    expect(host.windows.create).not.toHaveBeenCalled();
  });

  test.each([
    ["file", /not a folder/],
    ["link", /symbolic link or junction/],
  ] as const)("rejects a %s without following it", async (kind, reason) => {
    const host = system("win32");
    host.windows.read.mockResolvedValue(JSON.stringify({ kind }));
    await refused(path, host, reason);
    expect(host.windows.create).not.toHaveBeenCalled();
    expect(host.windows.realpath).not.toHaveBeenCalled();
  });
});

describe.each(["linux", "darwin"] as const)("%s", (platform) => {
  function setup() {
    const root = mkdtempSync(join(tmpdir(), "data-dir-"));
    const host = system(platform);
    onTestFinished(() => {
      rmSync(root, { recursive: true, force: true });
      expect(host.windows.read).not.toHaveBeenCalled();
      expect(host.windows.create).not.toHaveBeenCalled();
      expect(host.windows.realpath).not.toHaveBeenCalled();
    });
    return { root, host };
  }

  test("makes every missing parent usable even when the umask removes owner permissions", async () => {
    const { root, host } = setup();
    const parent = join(root, "one");
    const data = join(parent, "two");
    const previous = process.umask(0o777);
    try {
      expect(await prepareDataDir(data, host)).toEqual({
        path: realpathSync(data),
        identity: { kind: "posix", uid: statSync(root).uid },
      });
    } finally {
      process.umask(previous);
    }
    for (const folder of [parent, data]) expect(statSync(folder).mode & 0o777).toBe(0o700);
  });

  test("follows the real path and tightens group and other access only after checking ownership", async () => {
    const { root, host } = setup();
    const data = join(root, "data");
    const link = join(root, "link");
    mkdirSync(data);
    chmodSync(data, 0o755);
    symlinkSync(data, link);
    const uid = statSync(data).uid;
    host.getuid.mockReturnValueOnce(uid + 1);
    await refused(realpathSync(data), host, /belongs to user id/);
    expect(statSync(data).mode & 0o777).toBe(0o755);
    expect(await prepareDataDir(link, host)).toEqual({
      path: realpathSync(data),
      identity: { kind: "posix", uid },
    });
    expect(statSync(data).mode & 0o777).toBe(0o700);
    chmodSync(data, 0o500);
    await prepareDataDir(link, host);
    expect(statSync(data).mode & 0o777).toBe(0o500);
    chmodSync(data, 0o700);
  });

  test("refuses a missing user id and leaves a file in place", async () => {
    const { root, host } = setup();
    const data = join(root, "data");
    host.getuid.mockReturnValueOnce(undefined);
    await refused(data, host, /user id/);
    expect(existsSync(data)).toBe(false);
    writeFileSync(data, "kept");
    await refused(data, host, /not a folder/);
    expect(readFileSync(data, "utf8")).toBe("kept");
  });
});
