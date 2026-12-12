import { renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { failure, names, useHarness } from "./files-test-support.ts";
import { git, initRepository } from "./git-test-support.ts";

const harness = useHarness();

test.each([false, true])(
  "recursive files calls skip the literal data folder with Git %s",
  async (repository) => {
    const h = harness({ dataDir: "project/sub/da*ta" });
    h.write("sub/da*ta/page.html", "sample");
    h.write("sub/data/page.html", "sample");
    if (repository) {
      initRepository(h.env, h.project);
      git(h.env, h.project, "add", ".");
    }
    h.write("sub/da*ta/second.html", "sample");
    symlinkSync("sub", join(h.project, "alias"));
    expect(names(await h.list("alias"))).toEqual(["data"]);
    expect((await h.find("html")).paths).toEqual(["sub/data/page.html"]);
    for (const extra of [{}, { path: "alias" }]) {
      expect((await h.search("sample", extra)).files.map((file) => file.path)).toEqual([
        "sub/data/page.html",
      ]);
    }
    expect(
      (await failure(h.files.readPage("p", "alias/da*ta/page.html", new AbortController().signal)))
        .code,
    ).toBe("outside_folder");
    h.folders.set("nested", join(h.project, "alias/da*ta"));
    expect((await failure(h.rawList(undefined, "nested"))).code).toBe("outside_folder");
  },
);

test.each(["read", "list", "search", "page"])(
  "%s checks the opened handle after a parent becomes a link into the data folder",
  async (method) => {
    const h = harness({
      dataDir: "project/private",
      system: (base, root) => {
        const swap = () => {
          renameSync(join(root, "project/public"), join(root, "project/moved"));
          symlinkSync("private", join(root, "project/public"));
        };
        return {
          ...base,
          open: async (path) => {
            swap();
            return base.open(path);
          },
          openFolder: async (path) => {
            swap();
            return base.openFolder(path);
          },
        };
      },
    });
    for (const dir of ["public", "private"]) h.write(dir + "/sub/page.html", "sample");
    const path = "public/sub";
    const file = path + "/page.html";
    const result =
      method === "read"
        ? h.rawRead(file)
        : method === "list"
          ? h.rawList(path)
          : method === "search"
            ? h.rawSearch("sample", { path })
            : h.files.readPage("p", file, new AbortController().signal);
    expect((await failure(result)).code).toBe("outside_folder");
  },
);

test("a resolved data path is refused before opening a file or folder", async () => {
  const h = harness({
    dataDir: "project/private",
    system: (base) => {
      const unexpected = async () => {
        throw new Error("opened a data path");
      };
      return { ...base, open: unexpected, openFolder: unexpected };
    },
  });
  h.write("private/page.html", "sample");
  symlinkSync("private", join(h.project, "alias"));
  expect((await failure(h.rawRead("alias/page.html"))).code).toBe("outside_folder");
  expect((await failure(h.rawList("private"))).code).toBe("outside_folder");
  expect((await failure(h.rawSearch("sample", { path: "alias" }))).code).toBe("outside_folder");
});

test("find checks the root handle before listing files", async () => {
  const h = harness({
    dataDir: "project/private",
    system: (base, root) => ({
      ...base,
      openFolder: () => base.openFolder(Buffer.from(join(root, "project/private"))),
    }),
  });
  h.write("private/page.html", "sample");
  expect((await failure(h.rawFind("page"))).code).toBe("outside_folder");
  expect(h.gitRuns.count).toBe(0);
});
