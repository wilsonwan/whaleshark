import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { testZip } from "./test-zip.ts";
import { unpackZip } from "./unpack.ts";
import { BrokenArchive } from "./zip.ts";

const text = Buffer.from("a line that is there again and again\n".repeat(5_000));

function place(bytes: Buffer) {
  const folder = mkdtempSync(join(tmpdir(), "ws-unpack-"));
  onTestFinished(() => rmSync(folder, { recursive: true }));
  const archive = join(folder, "archive.zip");
  writeFileSync(archive, bytes);
  return { folder, archive, to: join(folder, "to") };
}
const unpack = ({ archive, to }: { archive: string; to: string }, signal?: AbortSignal) =>
  unpackZip(archive, to, signal ?? new AbortController().signal);

test("files and folders are unpacked, and programs can run", async () => {
  for (const isDeflated of [true, false])
    for (const isWide of [true, false]) {
      const at = place(
        testZip(
          [
            ["tools/", Buffer.alloc(0), 0o755],
            ["tools/run", text, 0o4775],
            ["tools/lib/empty", Buffer.alloc(0)],
            ["tools/lib/notes.txt", Buffer.from("Notes")],
          ],
          { isDeflated, isWide },
        ),
      );
      await unpack(at);
      expect(readFileSync(join(at.to, "tools/run")).equals(text)).toBe(true);
      expect(statSync(join(at.to, "tools/run")).mode & 0o7777).toBe(0o755 & ~process.umask());
      expect(statSync(join(at.to, "tools/lib/empty")).size).toBe(0);
      expect(readFileSync(join(at.to, "tools/lib/notes.txt"), "utf8")).toBe("Notes");
      expect(statSync(join(at.to, "tools/lib/notes.txt")).mode & 0o111).toBe(0);
    }
});

test("a name that leads out of the folder is refused", async () => {
  for (const name of ["../out", "/out", "a/../../out", "a//b", "..\\out"]) {
    const at = place(testZip([[name, text]]));
    await expect(unpack(at)).rejects.toBeInstanceOf(BrokenArchive);
    expect(existsSync(join(at.folder, "out"))).toBe(false);
  }
});

test("links, and files of another size than the archive says, are refused", async () => {
  const link = testZip([["link", Buffer.from("/etc/passwd")]]);
  const entry = link.indexOf(Buffer.from([0x50, 0x4b, 1, 2]));
  link.writeUInt32LE((0o120777 << 16) >>> 0, entry + 38);
  await expect(unpack(place(link))).rejects.toBeInstanceOf(BrokenArchive);
  for (const change of [-1, 1]) {
    const bytes = testZip([["file", text]]);
    const at = bytes.indexOf(Buffer.from([0x50, 0x4b, 1, 2])) + 24;
    bytes.writeUInt32LE(text.length + change, at);
    await expect(unpack(place(bytes))).rejects.toBeInstanceOf(BrokenArchive);
  }
});

test("it stops when it is told to", async () => {
  const end = new AbortController();
  end.abort();
  await expect(unpack(place(testZip([["file", text]])), end.signal)).rejects.toThrow();
});
