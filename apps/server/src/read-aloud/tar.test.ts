import { gunzipSync } from "node:zlib";
import { expect, test } from "vite-plus/test";
import { readTarMember } from "./tar.ts";
import { tgzOf, type TarEntry } from "./test-tar.ts";

async function* chunks(bytes: Buffer, size: number): AsyncGenerator<Buffer> {
  for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size);
}

async function read(entries: readonly TarEntry[], name: string, chunkSize = 4096) {
  const parts: Buffer[] = [];
  const found = await readTarMember(chunks(gunzipSync(tgzOf(entries)), chunkSize), name, (data) => {
    parts.push(Buffer.from(data));
    return Promise.resolve();
  });
  return { found, content: Buffer.concat(parts).toString() };
}

const library = "x".repeat(1300);
const entries: TarEntry[] = [
  { name: "rt/", type: "folder" },
  { name: "rt/README", content: "r".repeat(700) },
  { name: "rt/lib/libx.so", type: "link" },
  { name: "rt/lib/libx.so.1.2", content: library },
  { name: "rt/LICENSE", content: "MIT" },
];

test("the member's content comes whole, after entries of other sizes, in any chunking", async () => {
  for (const size of [1, 7, 512, 513, 100_000]) {
    expect(await read(entries, "rt/lib/libx.so.1.2", size)).toEqual({
      found: true,
      content: library,
    });
  }
  expect(await read(entries, "rt/LICENSE")).toEqual({ found: true, content: "MIT" });
});

test("a name in the ustar prefix field matches, and an empty member is found", async () => {
  const long = `${"deep/".repeat(30)}lib/libx.so`;
  expect(await read([{ name: long, prefixed: true, content: "abc" }], long)).toEqual({
    found: true,
    content: "abc",
  });
  expect(await read([{ name: "empty" }], "empty")).toEqual({ found: true, content: "" });
});

test("a missing name, a folder or a link of that name is not found", async () => {
  expect(await read(entries, "rt/lib/missing")).toEqual({ found: false, content: "" });
  expect(await read(entries, "rt/")).toEqual({ found: false, content: "" });
  expect(await read(entries, "rt/lib/libx.so")).toEqual({ found: false, content: "" });
});

test("a header with no octal size is refused", async () => {
  const tar = gunzipSync(tgzOf([{ name: "a", content: "a" }]));
  tar.write("zz", 124);
  await expect(readTarMember(chunks(tar, 512), "a", () => Promise.resolve())).rejects.toThrow(
    "no size",
  );
});
