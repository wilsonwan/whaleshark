import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vite-plus/test";
import { expectNoneOf, useHarness, type Harness } from "./files-test-support.ts";
import { initRepository, pathWith, writeGitWrapper } from "./git-test-support.ts";

vi.setConfig({ testTimeout: 120_000 });

const harness = useHarness();

function ignoredNames(result: { entries: readonly { name: string; ignored?: true }[] }): string[] {
  return result.entries.filter((entry) => entry.ignored).map((entry) => entry.name);
}

function repositoryWithIgnoredFiles(h: Harness): void {
  initRepository(h.baseEnv, h.project);
  h.write(".gitignore", "build/\n*.log\n");
  h.write("src/a.ts", "x");
  h.write("build/out.js", "x");
  h.write("build/sub/deep.js", "x");
  h.write("x.log", "x");
  h.write("keep.txt", "x");
}

describe("files.list ignored marks", () => {
  test("marks what Git ignores in a repository, and only that", async () => {
    const h = harness();
    repositoryWithIgnoredFiles(h);
    const listed = await h.list();
    expect(listed.ignored).toBe("marked");
    expect(ignoredNames(listed).toSorted()).toEqual(["build", "x.log"]);
    expect(listed.entries.map((entry) => entry.name)).toEqual([
      "build",
      "src",
      ".gitignore",
      "keep.txt",
      "x.log",
    ]);
  });

  test("marks every entry of an ignored folder", async () => {
    const h = harness();
    repositoryWithIgnoredFiles(h);
    const listed = await h.list("build");
    expect(listed.ignored).toBe("marked");
    expect(listed.entries.map((entry) => entry.name)).toEqual(["sub", "out.js"]);
    expect(ignoredNames(listed)).toEqual(["sub", "out.js"]);
  });

  test("marks a folder that holds only ignored files", async () => {
    const h = harness();
    initRepository(h.baseEnv, h.project);
    h.write(".gitignore", "*.tmp\n");
    h.write("cache/a.tmp", "x");
    h.write("cache/b.tmp", "x");
    h.write("mixed/a.tmp", "x");
    h.write("mixed/b.txt", "x");
    const listed = await h.list();
    expect(ignoredNames(listed)).toEqual(["cache"]);
  });

  test("follows the repository's ignore files in a project that is a subfolder of it", async () => {
    const h = harness({ project: "repo/pkg" });
    initRepository(h.baseEnv, join(h.root, "repo"));
    h.write("../.gitignore", "build/\n*.log\n");
    h.write("src/a.ts", "x");
    h.write("build/out.js", "x");
    h.write("x.log", "x");
    const listed = await h.list();
    expect(listed.path).toBe("");
    expect(listed.ignored).toBe("marked");
    expect(ignoredNames(listed).toSorted()).toEqual(["build", "x.log"]);
    expect(ignoredNames(await h.list("build"))).toEqual(["out.js"]);
  });

  test("gives no marks in a plain folder, and lists node_modules", async () => {
    const h = harness();
    h.write(".gitignore", "node_modules/\n");
    h.write("node_modules/pkg/index.js", "x");
    const listed = await h.list();
    expect(listed.ignored).toBe("none");
    expect(listed.entries.map((entry) => entry.name)).toEqual(["node_modules", ".gitignore"]);
    expect(ignoredNames(listed)).toEqual([]);
    expect(h.logs).toEqual([]);
  });

  test("says unknown when Git is missing, and logs the reason without a path", async () => {
    const h = harness({
      environment: (base, root) => {
        const empty = join(root, "empty-bin");
        mkdirSync(empty);
        return { ...base, PATH: empty };
      },
    });
    repositoryWithIgnoredFiles(h);
    const listed = await h.list();
    expect(listed.ignored).toBe("unknown");
    expect(ignoredNames(listed)).toEqual([]);
    expect(listed.entries).toHaveLength(5);
    expect(h.logs).toHaveLength(1);
    expect(h.logs[0]).toContain("git_unavailable");
    expect(expectNoneOf(h.logs, [h.project, h.root, "build", "x.log", "keep.txt"])).toEqual([]);
  });

  test("says unknown when Git fails", async () => {
    const h = harness({
      environment: (base, root) => {
        const bin = join(root, "bin");
        writeGitWrapper(
          bin,
          base,
          'case "$*" in *ls-files*) echo "boom in the secret place" >&2; exit 1;; esac',
        );
        return { ...base, PATH: pathWith(base, bin) };
      },
    });
    repositoryWithIgnoredFiles(h);
    const listed = await h.list();
    expect(listed.ignored).toBe("unknown");
    expect(listed.entries).toHaveLength(5);
    expect(h.logs).toHaveLength(1);
    expect(h.logs[0]).toContain("git_failed");
    expect(h.logs[0]).not.toContain("secret place");
    expect(expectNoneOf(h.logs, [h.project, h.root, "build", "x.log"])).toEqual([]);
  });

  test("says unknown when the output passes 4 MiB", async () => {
    const h = harness({
      environment: (base, root) => {
        const bin = join(root, "bin");
        writeGitWrapper(
          bin,
          base,
          `case "$*" in *ls-files*) head -c 5242880 /dev/zero | tr '\\0' 'a'; exit 0;; esac`,
        );
        return { ...base, PATH: pathWith(base, bin) };
      },
    });
    repositoryWithIgnoredFiles(h);
    const listed = await h.list();
    expect(listed.ignored).toBe("unknown");
    expect(ignoredNames(listed)).toEqual([]);
    expect(listed.entries).toHaveLength(5);
    expect(h.logs).toHaveLength(1);
    expect(h.logs[0]).toContain("too_large");
    expect(expectNoneOf(h.logs, [h.project, h.root, "build"])).toEqual([]);
  });
});
