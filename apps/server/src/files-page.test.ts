import { renameSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { maxRunningFileCalls } from "./files-methods.ts";
import { expectNoneOf, failure, useHarness, type Harness } from "./files-test-support.ts";

const harness = useHarness();
const limit = 4 * 1024 * 1024;

function read(h: Harness, path: string) {
  return h.files.readPage("p", path, new AbortController().signal);
}

test("a page is read whole, including a byte order mark and line endings", async () => {
  const h = harness({ clock: "fake" });
  const html = "\ufeff<p>résumé</p>\r\n\t<script>location='/'</script>";
  h.write("sub/report.htm", html);
  expect(await read(h, "sub/report.htm")).toBe(html);
  h.write("report.html", Buffer.from([0xc0, 0x80]));
  expect(await failure(read(h, "report.html"))).toEqual({
    code: errorCode.invalidParams,
    message: "The page must be valid UTF-8.",
  });
});

test("a path outside the session or through .git opens nothing", async () => {
  const opened: string[] = [];
  const h = harness({
    clock: "fake",
    system: (base) => ({
      ...base,
      open: (path) => {
        opened.push(path.toString());
        return base.open(path);
      },
    }),
  });
  writeFileSync(join(h.root, "outside.html"), "outside content");
  symlinkSync("../outside.html", join(h.project, "link.html"));
  h.write(".git/private.html");
  symlinkSync(".git/private.html", join(h.project, "private.html"));
  const paths = [
    "link.html",
    "../missing.html",
    "/absolute.html",
    ".git/private.html",
    ".GIT/missing.html",
    "private.html",
  ];
  for (const path of paths) {
    const refused = await failure(read(h, path));
    expect(refused.code, path).toBe(errorCode.outsideFolder);
    expect(refused.message).not.toContain(path);
  }
  expect(opened).toEqual([]);
  expect(expectNoneOf(h.logs, [...paths, h.root, "outside content"])).toEqual([]);
});

test("a page needs a regular file with an HTML name", async () => {
  const h = harness({ clock: "fake" });
  h.mkdir("folder");
  h.write("report.txt");
  h.write("page.html");
  symlinkSync("report.txt", join(h.project, "alias.html"));
  symlinkSync("page.html", join(h.project, "alias.txt"));
  for (const path of ["report.txt", "alias.html", "alias.txt"]) {
    expect((await failure(read(h, path))).code, path).toBe(errorCode.invalidParams);
  }
  expect((await failure(read(h, "folder"))).code).toBe(errorCode.notAFile);
  expect((await failure(read(h, "missing.html"))).code).toBe(errorCode.notFound);
});

test.each([
  ["folder/page.html", errorCode.notAFile],
  ["folder", errorCode.outsideFolder],
])("reads nothing when %s becomes a link after resolution", async (part, code) => {
  let reads = 0;
  const h = harness({
    clock: "fake",
    system: (base, root) => ({
      ...base,
      async open(path) {
        const name = join(root, "project", part);
        renameSync(name, name + ".old");
        symlinkSync(join(root, part), name);
        const file = await base.open(path);
        return {
          ...file,
          read: (...args) => {
            reads++;
            return file.read(...args);
          },
        };
      },
    }),
  });
  h.write("folder/page.html", "inside");
  h.write("../folder/page.html", "outside");
  expect((await failure(read(h, "folder/page.html"))).code).toBe(code);
  expect(reads).toBe(0);
});

test("stat rejects one byte over 4 MiB before a read, and a growing file stops at that byte", async () => {
  let grow = false;
  let total = 0;
  const h = harness({
    clock: "fake",
    system: (base) => ({
      ...base,
      async open(path) {
        const file = await base.open(path);
        return {
          ...file,
          async stat() {
            const stat = await file.stat();
            if (grow) truncateSync(path, limit * 2);
            return stat;
          },
          async read(buffer, offset, length, position) {
            const count = await file.read(buffer, offset, Math.min(length, 65536), position);
            total += count;
            return count;
          },
        };
      },
    }),
  });
  const path = "large.html";
  h.write(path);
  truncateSync(join(h.project, path), limit + 1);
  expect((await failure(read(h, path))).code).toBe(errorCode.invalidParams);
  expect(total).toBe(0);
  truncateSync(join(h.project, path), limit);
  expect((await read(h, path)).length).toBe(limit);
  expect(total).toBe(limit);
  total = 0;
  truncateSync(join(h.project, path), 1);
  grow = true;
  expect((await failure(read(h, path))).code).toBe(errorCode.invalidParams);
  expect(total).toBe(limit + 1);
});

test("a page waits behind file reads and can be cancelled while waiting", async () => {
  const h = harness({ clock: "fake" });
  h.write("file");
  const reads = Array.from({ length: maxRunningFileCalls }, () => h.rawRead("file"));
  const controller = new AbortController();
  const waiting = h.files.readPage("p", "report.html", controller.signal);
  expect(h.files.waiting).toBe(1);
  controller.abort();
  expect(h.files.waiting).toBe(0);
  await expect(waiting).rejects.toBe(controller.signal.reason);
  await Promise.all(reads);
});
