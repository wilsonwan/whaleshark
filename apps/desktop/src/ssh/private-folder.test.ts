import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import {
  controlPathFor,
  ensurePrivateFolder,
  maxControlPathBytes,
  privateFolderPath,
} from "./private-folder";
import { temporaryFolder } from "./test-support";

let root: string;
let remove: () => Promise<void>;
beforeEach(async () => {
  ({ path: root, remove } = await temporaryFolder());
});
afterEach(() => remove());

const uid = process.getuid!();

describe("the private folder", () => {
  test("is in XDG_RUNTIME_DIR when that is absolute, else in the temp folder", () => {
    expect(
      privateFolderPath({
        env: { XDG_RUNTIME_DIR: "/run/user/1000" },
        uid: 1000,
        tmpdir: "/tmp",
        instance: "app",
      }),
    ).toBe("/run/user/1000/whaleshark-app");
    for (const XDG_RUNTIME_DIR of [undefined, "", "relative/run"]) {
      expect(
        privateFolderPath({ env: { XDG_RUNTIME_DIR }, uid: 1000, tmpdir: "/tmp", instance: "x1" }),
      ).toBe("/tmp/whaleshark-1000-x1");
    }
  });

  test("names the instance, so two instances never share a folder", () => {
    const folder = (instance: string) =>
      privateFolderPath({ env: { XDG_RUNTIME_DIR: "/run/u" }, uid: 1, tmpdir: "/tmp", instance });
    expect(folder("app")).toBe("/run/u/whaleshark-app");
    expect(folder("a1b2c3")).toBe("/run/u/whaleshark-a1b2c3");
  });

  test.each([47, 48, 49, 50, 53, 54, 55])(
    "both instance sockets fit with a %i-byte runtime path",
    (length) => {
      const runtime = "/" + "a".repeat(length - 1);
      const folder = privateFolderPath({
        env: { XDG_RUNTIME_DIR: runtime },
        uid: 1000,
        tmpdir: "/tmp",
        instance: "0123456789ab",
      });
      expect(Buffer.byteLength(join(folder, "askpass.sock"))).toBeLessThanOrEqual(
        maxControlPathBytes,
      );
      expect(controlPathFor(folder, "0123456789ab").ok).toBe(true);
      expect(controlPathFor(folder, "0123456789ab-0").ok).toBe(true);
      if (length === 47) expect(folder).toBe(join(runtime, "whaleshark-0123456789ab"));
    },
  );

  test("a long temporary directory still leaves room for both instance sockets", () => {
    const folder = privateFolderPath({
      env: {},
      uid: 1000,
      tmpdir: "/" + "a".repeat(51),
      instance: "0123456789ab",
    });
    expect(Buffer.byteLength(join(folder, "askpass.sock"))).toBeLessThanOrEqual(
      maxControlPathBytes,
    );
    expect(controlPathFor(folder, "0123456789ab").ok).toBe(true);
  });

  test.each([0o750, 0o705, 0o770, 0o707])("an existing folder with mode %o is refused", (mode) => {
    const path = join(root, "wide");
    mkdirSync(path);
    chmodSync(path, mode);
    const result = ensurePrivateFolder(path, uid);
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).toContain(path);
  });

  test("an existing folder of another owner is refused", () => {
    const path = join(root, "theirs");
    mkdirSync(path, { mode: 0o700 });
    expect(ensurePrivateFolder(path, uid + 1)).toEqual({
      ok: false,
      message: `The private folder ${path} cannot be used: it belongs to another user.`,
    });
  });

  test("a file or a link in its place is refused", () => {
    const file = join(root, "file");
    writeFileSync(file, "");
    expect(ensurePrivateFolder(file, uid)).toMatchObject({ ok: false });
    mkdirSync(join(root, "target"), { mode: 0o700 });
    const link = join(root, "link");
    symlinkSync(join(root, "target"), link);
    expect(ensurePrivateFolder(link, uid)).toMatchObject({ ok: false });
  });

  test("a folder that cannot be made is refused with the reason", () => {
    expect(ensurePrivateFolder(join(root, "missing", "deeper"), uid)).toMatchObject({
      ok: false,
      message: expect.stringContaining("ENOENT"),
    });
  });

  test("the control socket is <folder>/<id>.ctl, and a path over 90 bytes fails naming the path", () => {
    const folder = "/" + "a".repeat(maxControlPathBytes - "/0123456789ab.ctl".length - 1);
    const fits = controlPathFor(folder, "0123456789ab");
    expect(fits).toEqual({ ok: true, path: `${folder}/0123456789ab.ctl` });
    expect(Buffer.byteLength((fits as { path: string }).path)).toBe(90);
    const longer = controlPathFor(folder + "a", "0123456789ab");
    expect(longer).toEqual({
      ok: false,
      message: `The control socket path ${folder}a/0123456789ab.ctl is longer than 90 bytes.`,
    });
  });

  test.each([
    "/run/a b",
    "/run/a\tb",
    "/run/a\nb",
    '/run/a"b',
    "/run/a'b",
    "/run/a\\b",
    "/run/${HOME}",
  ])("a path ssh cannot take as an option is refused: %j", (folder) => {
    expect(controlPathFor(folder, "0123456789ab")).toMatchObject({
      ok: false,
      message: expect.stringMatching(
        /^The control socket path \P{Cc}+ cannot be given to ssh: it holds a space, a quote, a backslash or \$\{\.$/u,
      ),
    });
  });

  test("a path with a percent sign, a dollar sign or other letters is taken", () => {
    expect(controlPathFor("/run/50%/$é#", "0123456789ab")).toMatchObject({ ok: true });
  });
});
