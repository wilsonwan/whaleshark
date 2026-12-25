import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode, maxBuildBytes } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { expectNoneOf, failure, useHarness, type Harness } from "./files-test-support.ts";

const harness = useHarness();

function read(h: Harness, path: string, taken = Infinity) {
  return h.files.readBuild("p", path, new AbortController().signal, async (size, pieces) => {
    const parts: Buffer[] = [];
    for await (const piece of pieces) {
      parts.push(piece);
      if (parts.length >= taken) break;
    }
    return { size, bytes: Buffer.concat(parts) };
  });
}

test("the file of a build comes in pieces, which together are the whole of it", async () => {
  const h = harness({ clock: "fake" });
  const whole = Buffer.alloc(9 * 1024 * 1024, "whale");
  h.write("out/app.apk", whole);
  const { size, bytes } = await read(h, "out/app.apk");
  expect(size).toBe(whole.length);
  expect(bytes.equals(whole)).toBe(true);
  expect((await read(h, "out/app.apk", 1)).bytes.length).toBeLessThan(size);
});

test("a build outside the folder of the session or that is too large is refused", async () => {
  const h = harness({ clock: "fake" });
  writeFileSync(join(h.root, "outside.apk"), "outside content");
  symlinkSync("../outside.apk", join(h.project, "link.apk"));
  const paths = ["link.apk", "../outside.apk", join(h.root, "outside.apk")];
  for (const path of paths)
    expect((await failure(read(h, path))).code, path).toBe(errorCode.outsideFolder);
  expect(expectNoneOf(h.logs, [h.root, "outside content"])).toEqual([]);

  const large = harness({
    clock: "fake",
    system: (base) => ({
      ...base,
      open: async (path) => {
        const file = await base.open(path);
        const stat = async () => ({ ...(await file.stat()), size: BigInt(maxBuildBytes) + 1n });
        return { ...file, stat };
      },
    }),
  });
  large.write("large.apk");
  expect(await failure(read(large, "large.apk"))).toMatchObject({
    code: errorCode.invalidParams,
    message: "A build is at most 1 GiB.",
  });
});
