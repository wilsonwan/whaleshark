import { describe, expect, test } from "vite-plus/test";
import { entityKinds } from "./directory.ts";
import { entryPath, foldersListParamsSchema, foldersListResultSchema } from "./folders.ts";
import { methods } from "./methods.ts";
import { projectPlacesMethods } from "./project-places.ts";
import { clientPathSchema } from "./paths.ts";
import {
  projectsAddParamsSchema,
  projectsAddResultSchema,
  projectsRenameParamsSchema,
  projectsRenameResultSchema,
} from "./projects.ts";

const id = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";
const project = { id, name: "api", path: "/home/ada/code/api" };

test("projects.setArchived takes an id and a boolean and keeps the project live", () => {
  const { params, result } = methods["projects.setArchived"];
  for (const archived of [true, false]) {
    expect(params.parse({ id, archived })).toEqual({ id, archived });
    const data = { name: project.name, path: project.path, ...(archived && { archived }) };
    expect(entityKinds.project.data.parse(data)).toEqual(data);
    const reply = { project: { id, ...data } };
    expect(result.parse(reply)).toEqual(reply);
  }
  for (const invalid of [{ id }, { id: "", archived: true }, { id, archived: "false" }]) {
    expect(params.safeParse(invalid).success).toBe(false);
  }
  expect(result.safeParse({ project: { ...project, archived: false } }).success).toBe(false);
  expect(projectsAddResultSchema.parse({ project })).toEqual({ project });
});

test("moving one session accepts folder ids and the private sentinel, never paths", () => {
  const { params, result } = projectPlacesMethods["sessions.moveToFolder"];
  const move = { session: "s", project: id, destination: "no-folder" };
  expect(params.parse(move)).toEqual(move);
  expect(params.parse({ ...move, destination: "other" }).destination).toBe("other");
  expect(result.parse({ project: id })).toEqual({ project: id });
  for (const bad of [
    undefined,
    "",
    "/tmp/shop",
    "C:\\work",
    "../shop",
    "./shop",
    "~/shop",
    "a".repeat(201),
  ]) {
    for (const field of Object.keys(move))
      expect(params.safeParse({ ...move, [field]: bad }).success).toBe(false);
    expect(result.safeParse({ project: bad }).success).toBe(false);
  }
});

test("leaving a missing folder requires the session and its expected project and returns a project", () => {
  const { params, result } = projectPlacesMethods["sessions.continueWithoutFolder"];
  const request = { session: "s", project: id };
  expect(params.parse(request)).toEqual(request);
  expect(result.parse({ project: id })).toEqual({ project: id });
  for (const bad of [undefined, "", "x".repeat(1000)]) {
    expect(params.safeParse({ ...request, session: bad }).success).toBe(false);
    expect(params.safeParse({ ...request, project: bad }).success).toBe(false);
    expect(result.safeParse({ project: bad }).success).toBe(false);
  }
});

describe("paths a client sends", () => {
  test.each(["/home/ada/../ada//code/", "~", "~/code"])("%s is valid", (path) => {
    expect(clientPathSchema.safeParse(path).success).toBe(true);
  });

  test("folders.list and projects.add follow the path rules", () => {
    for (const path of ["projects", "~other/x", `/${"a".repeat(4096)}`, "/a\u0000"]) {
      expect(foldersListParamsSchema.safeParse({ path }).success, path).toBe(false);
      expect(projectsAddParamsSchema.safeParse({ path }).success, path).toBe(false);
    }
    expect(projectsAddParamsSchema.safeParse({}).success).toBe(false);
  });
});

describe("folders.list params", () => {
  test("every param is optional, and unknown ones are dropped", () => {
    expect(foldersListParamsSchema.parse({})).toEqual({});
    expect(foldersListParamsSchema.parse({ path: "~", hidden: true, files: true })).toEqual({
      path: "~",
      hidden: true,
    });
  });
});

describe("projects.rename params", () => {
  const rename = (name: unknown) => projectsRenameParamsSchema.safeParse({ id, name });

  test.each(["Payments", "a"])("the name %j is trimmed", (name) => {
    expect(rename(`  ${name}  `)).toEqual({ success: true, data: { id, name } });
  });

  test.each([
    ["only white space", "   "],
    ["101 whales", "🐋".repeat(101)],
    ["a line feed", "Pay\nments"],
    ["a C1 control character", "Pay\u0085ments"],
  ])("%s is invalid", (_, name) => {
    expect(rename(name).success).toBe(false);
  });
});

describe("results", () => {
  test("unknown fields in each result, project and entry are dropped", () => {
    expect(
      foldersListResultSchema.parse({
        path: "/home/ada",
        parent: "/home",
        home: "/home/ada",
        entries: [
          { name: "code", git: false, link: false, readable: true, size: 4096, project: id },
        ],
        truncated: false,
        next: "page 2",
      }),
    ).toEqual({
      path: "/home/ada",
      parent: "/home",
      home: "/home/ada",
      entries: [{ name: "code", git: false, link: false, readable: true, project: id }],
      truncated: false,
    });
    expect(
      projectsAddResultSchema.parse({ project: { ...project, trusted: true }, at: 1 }),
    ).toEqual({ project });
    expect(projectsRenameResultSchema.parse({ project: { ...project, colour: "x" } })).toEqual({
      project,
    });
  });
});

test("an entry's path is the listing's path, a slash and its name, with no doubled slash", () => {
  expect(entryPath("/home/ada", "code")).toBe("/home/ada/code");
  expect(entryPath("/", "home")).toBe("/home");
});
