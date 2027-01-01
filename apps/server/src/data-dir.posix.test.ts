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
import { describe, expect, onTestFinished, test } from "vite-plus/test";
import { prepareDataDir } from "./data-dir.ts";
import { refused, system } from "./data-dir-test-support.ts";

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
