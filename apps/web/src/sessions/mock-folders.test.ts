import { describe, expect, test, vi } from "vite-plus/test";
import { project } from "../test/sessions";
import { createMockSource } from "./mock";
import {
  compareNames,
  file,
  folder,
  link,
  maxEntriesRead,
  maxFoldersListed,
  maxProjects,
  projectNameFor,
  repo,
  type FolderTree,
  type TreeEntry,
} from "./mock-folders";
import type { FolderListing, Outcome } from "./project-actions";
import { sampleProjects, sampleSet } from "./sample";
import { sampleFolderTree, sampleHome } from "./sample-folders";

function tree(entries: Record<string, TreeEntry>): FolderTree {
  return { home: "/home/u", root: folder({ home: folder({ u: folder(entries) }) }) };
}

function source(
  entries: Record<string, TreeEntry>,
  projects = [project("p", "kept", "/home/u/kept")],
) {
  return createMockSource({ projects, sessions: [], folders: tree(entries) });
}

function listing(outcome: Outcome<FolderListing>): FolderListing {
  if (!outcome.ok) throw new Error(`The listing failed: ${outcome.failure.message}`);
  return outcome.value;
}

const names = (outcome: Outcome<FolderListing>) => listing(outcome).entries.map((e) => e.name);

function numbered(count: number, make: () => TreeEntry = () => folder()) {
  const entries: Record<string, TreeEntry> = {};
  for (let index = 0; index < count; index++)
    entries[`n${String(index).padStart(5, "0")}`] = make();
  return entries;
}

describe("listing", () => {
  test("lists the home folder with no path, by its real path, with its parent and home", async () => {
    const mock = source({ a: folder() });
    const result = listing(await mock.listFolder({ hidden: false }));
    expect(result).toMatchObject({ path: "/home/u", parent: "/home", home: "/home/u" });
    expect(listing(await mock.listFolder({ path: "/", hidden: false }))).toMatchObject({
      path: "/",
      parent: null,
      entries: [{ name: "home" }],
    });
  });

  test("lists folders only, sorted ignoring case with ties in byte order", async () => {
    const mock = source({
      b: folder(),
      B: folder(),
      a: folder(),
      Ä: folder(),
      "z.txt": file(),
      C: folder(),
    });
    expect(names(await mock.listFolder({ hidden: false }))).toEqual(["a", "B", "b", "C", "Ä"]);
    expect(["b", "B", "a"].sort(compareNames)).toEqual(["a", "B", "b"]);
  });

  test("leaves out hidden folders unless asked", async () => {
    const mock = source({ ".hidden": folder(), shown: folder() });
    expect(names(await mock.listFolder({ hidden: false }))).toEqual(["shown"]);
    expect(names(await mock.listFolder({ hidden: true }))).toEqual([".hidden", "shown"]);
  });

  test("marks links, Git repositories, folders that cannot be listed, and projects", async () => {
    const mock = source({
      kept: repo(),
      git: folder({ ".git": file() }),
      plain: folder(),
      locked: folder({ ".git": folder() }, true),
      "to-kept": link("kept"),
      "to-file": link("/home/u/notes.txt"),
      broken: link("/nowhere"),
      "notes.txt": file(),
    });
    const result = listing(await mock.listFolder({ hidden: false }));
    expect(result.entries).toEqual([
      { name: "git", git: true, link: false, readable: true },
      { name: "kept", git: true, link: false, readable: true, project: "p" },
      { name: "locked", git: false, link: false, readable: false },
      { name: "plain", git: false, link: false, readable: true },
      { name: "to-kept", git: true, link: true, readable: true, project: "p" },
    ]);
    const inside = listing(await mock.listFolder({ path: "/home/u/kept", hidden: false }));
    expect(inside.project).toBe("p");
  });

  test("follows links, `.` and `..` to the real path", async () => {
    const mock = source({ a: folder({ b: folder() }), up: link("a/b/../..") });
    expect(listing(await mock.listFolder({ path: "~/up/a/./b", hidden: false })).path).toBe(
      "/home/u/a/b",
    );
    expect(listing(await mock.listFolder({ path: "~", hidden: false })).path).toBe("/home/u");
  });

  test("returns at most 2,000 folders, the first by name, and says it is truncated", async () => {
    const mock = source(numbered(2500));
    const result = listing(await mock.listFolder({ hidden: false }));
    expect(result.entries).toHaveLength(maxFoldersListed);
    expect(result.entries.at(-1)?.name).toBe("n01999");
    expect(result.truncated).toBe(true);
    const exact = listing(await source(numbered(maxFoldersListed)).listFolder({ hidden: false }));
    expect(exact.truncated).toBe(false);
  });

  test("reads at most 20,000 entries of every type", async () => {
    const mock = source({ ...numbered(maxEntriesRead, file), zz: folder() });
    const result = listing(await mock.listFolder({ hidden: false }));
    expect(result.entries).toEqual([]);
    expect(result.truncated).toBe(true);
  });

  test("refuses as the server does, with the same codes", async () => {
    const mock = source({
      "notes.txt": file(),
      locked: folder({ inner: folder() }, true),
      loop: link("loop"),
    });
    const failure = async (path: string) => {
      const outcome = await mock.listFolder({ path, hidden: false });
      return outcome.ok ? undefined : outcome.failure;
    };
    expect(await failure("/home/u/gone")).toEqual({
      code: "not_found",
      message: "The folder /home/u/gone does not exist",
    });
    expect(await failure("~/notes.txt/x")).toMatchObject({ code: "not_found" });
    expect(await failure("~/loop")).toMatchObject({ code: "not_found" });
    expect(await failure("~/notes.txt")).toEqual({
      code: "not_a_folder",
      message: "/home/u/notes.txt is not a folder",
    });
    expect(await failure("~/locked")).toEqual({
      code: "permission_denied",
      message: "You cannot list the folder /home/u/locked",
    });
    expect(await failure("~/locked/inner")).toMatchObject({ code: "permission_denied" });
    expect(await failure("relative")).toMatchObject({ code: "invalid_params" });
  });
});

describe("adding and renaming", () => {
  test("adds a folder by its real path, names it after its folder, and reports the change", async () => {
    const mock = source({ a: folder({ "My App ": folder() }), to: link("a") });
    const listener = vi.fn();
    mock.subscribe(listener);
    const outcome = await mock.addProject("~/to/My App ");
    expect(outcome).toMatchObject({
      ok: true,
      value: { name: "My App", path: "/home/u/a/My App " },
    });
    const added = outcome.ok ? outcome.value : undefined;
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ projects: [added] }));
    expect(mock.getState()!.projects).toContainEqual(added);
    const inside = listing(await mock.listFolder({ path: "/home/u/a", hidden: false }));
    expect(inside.entries[0]?.project).toBe(added?.id);
  });

  test("refuses as the server does, with the same codes", async () => {
    const mock = source({ kept: folder(), "notes.txt": file(), locked: folder({}, true) });
    const failure = async (path: string) => {
      const outcome = await mock.addProject(path);
      return outcome.ok ? undefined : outcome.failure;
    };
    expect(await failure("~/kept")).toEqual({
      code: "already_added",
      message: "/home/u/kept is already the project kept",
    });
    expect(await failure("~/gone")).toMatchObject({ code: "not_found" });
    expect(await failure("~/notes.txt")).toMatchObject({ code: "not_a_folder" });
    expect(await failure("~/locked")).toMatchObject({ code: "permission_denied" });
    expect(await failure("")).toMatchObject({ code: "invalid_params" });
    expect(mock.getState()!.projects).toHaveLength(1);
  });

  test("refuses a folder whose real path holds a control character", async () => {
    const mock = source({ "bad\u0001name": folder() });
    expect(await mock.addProject("~/bad\u0001name")).toMatchObject({
      ok: false,
      failure: { code: "not_allowed" },
    });
  });

  test("refuses once it holds its most projects", async () => {
    const many = Array.from({ length: maxProjects }, (_, index) =>
      project(`p${index}`, `p${index}`, `/elsewhere/${index}`),
    );
    const mock = source({ a: folder() }, many);
    expect(await mock.addProject("~/a")).toMatchObject({
      ok: false,
      failure: { code: "too_many_projects" },
    });
  });

  test("a new project's name follows the server's rules", () => {
    expect(projectNameFor("/")).toBe("/");
    expect(projectNameFor("/a/\u0001\u0002")).toBe("Project");
    expect(projectNameFor(`/a/${"x".repeat(120)}`)).toBe("x".repeat(100));
    expect(projectNameFor(`/a/${"x".repeat(99)} y`)).toBe("x".repeat(99));
  });

  test("renames with the name rules, and reports the change", async () => {
    const mock = source({});
    const listener = vi.fn();
    mock.subscribe(listener);
    expect(await mock.renameProject("p", "  New name ")).toEqual({ ok: true, value: undefined });
    expect(mock.getState()!.projects[0]?.name).toBe("New name");
    expect(listener).toHaveBeenCalledOnce();
    expect(await mock.renameProject("p", "New name")).toEqual({ ok: true, value: undefined });
    expect(listener).toHaveBeenCalledOnce();
    for (const name of ["   ", "x".repeat(101), "a\u0007b"]) {
      expect(await mock.renameProject("p", name)).toMatchObject({
        ok: false,
        failure: { code: "invalid_params" },
      });
    }
    expect(await mock.renameProject("nope", "Name")).toEqual({
      ok: false,
      failure: { code: "not_found", message: 'No project has the id "nope"' },
    });
    expect(listener).toHaveBeenCalledOnce();
  });
});

describe("the sample tree", () => {
  const mock = () => createMockSource(sampleSet(Date.now()));

  test("holds every sample project's folder under the home folder", async () => {
    const sample = mock();
    for (const entry of sampleProjects) {
      expect(entry.path.startsWith(`${sampleHome}/`)).toBe(true);
      const result = listing(await sample.listFolder({ path: entry.path, hidden: false }));
      expect(result).toMatchObject({ path: entry.path, project: entry.id });
    }
    expect(listing(await sample.listFolder({ hidden: false })).path).toBe(sampleHome);
  });

  test("holds Git repositories and folders that are not, hidden folders, a link, a folder that cannot be listed, a truncated folder and a deep folder", async () => {
    const sample = mock();
    const seen = { git: false, plain: false, hidden: false, link: false, locked: false };
    let truncated = false;
    let deepest = 0;
    const visit = async (path: string, depth: number) => {
      const result = listing(await sample.listFolder({ path, hidden: true }));
      truncated ||= result.truncated;
      deepest = Math.max(deepest, depth);
      for (const entry of result.entries) {
        if (entry.git) seen.git = true;
        else if (entry.readable) seen.plain = true;
        if (entry.name.startsWith(".")) seen.hidden = true;
        if (entry.link) seen.link = true;
        if (!entry.readable) seen.locked = true;
        if (entry.readable && !entry.link && !result.truncated) {
          await visit(`${result.path === "/" ? "" : result.path}/${entry.name}`, depth + 1);
        }
      }
    };
    await visit(sampleHome, 0);
    expect(seen).toEqual({ git: true, plain: true, hidden: true, link: true, locked: true });
    expect(truncated).toBe(true);
    expect(deepest).toBeGreaterThanOrEqual(3);
    expect(sampleFolderTree().home).toBe(sampleHome);
  });
});
