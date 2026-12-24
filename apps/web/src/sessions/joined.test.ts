import { expect, test } from "vite-plus/test";
import { entryOf, joinProjects, projectOn } from "./joined";
import type { Project } from "./model";

const project = (machine: string, id: string, own: Partial<Project> = {}): Project => ({
  machine,
  id,
  name: id,
  path: `/code/${id}`,
  trust: "ask",
  ...own,
});
const key = "github.com/acme/atlas";

test("projects with one key on several computers are one entry that knows its address", () => {
  const projects = [
    project("office", "a", { sharedKey: key }),
    project("office", "b"),
    project("laptop", "c", { sharedKey: key, address: "https://github.com/acme/atlas" }),
  ];
  const [atlas, other] = joinProjects(projects);
  expect(atlas).toMatchObject({ name: "a", address: "https://github.com/acme/atlas" });
  expect(atlas!.projects.map(({ id }) => id)).toEqual(["a", "c"]);
  expect(other).toEqual({ id: "b", name: "b", projects: [projects[1]] });
  expect(entryOf(projects, "c")).toBe(atlas);
  expect(projectOn(atlas!, "laptop")).toBe(projects[2]);
  expect(projectOn(atlas!, "shelf")).toBeUndefined();
});

test("the entry has the same id while the project is on any computer", () => {
  const both = [
    project("office", "a", { sharedKey: key }),
    project("laptop", "c", { sharedKey: key }),
  ];
  expect(joinProjects(both)[0]!.id).toBe(joinProjects([both[1]!])[0]!.id);
});

test("projects kept apart, without a key, or twice on one computer are entries of their own", () => {
  const projects = [
    project("office", "a", { sharedKey: "folder:notes", apart: true }),
    project("laptop", "b", { sharedKey: "folder:notes", apart: true }),
    project("office", "c", { sharedKey: key }),
    project("office", "d", { sharedKey: key }),
  ];
  expect(joinProjects(projects).map((entry) => entry.projects.map(({ id }) => id))).toEqual([
    ["a"],
    ["b"],
    ["c"],
    ["d"],
  ]);
});
