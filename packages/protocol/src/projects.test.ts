import { describe, expect, test } from "vite-plus/test";
import { entityListSchema } from "./directory.ts";
import { eventExamples, messageExamples, methodExamples } from "./examples.ts";
import { entryPath, foldersListParamsSchema, foldersListResultSchema } from "./folders.ts";
import { errorCode } from "./messages.ts";
import { methods } from "./methods.ts";
import { clientPathSchema } from "./paths.ts";
import {
  projectsAddParamsSchema,
  projectsAddResultSchema,
  projectsRenameParamsSchema,
  projectsRenameResultSchema,
} from "./projects.ts";

const id = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";
const project = { id, name: "api", path: "/home/ada/code/api" };

describe("paths a client sends", () => {
  test.each(["/", "/home/ada", "/home/ada/../ada//code/", "~", "~/", "~/code", "/a b/ü/🐋"])(
    "%s is valid",
    (path) => {
      expect(clientPathSchema.safeParse(path).success).toBe(true);
    },
  );

  test.each([
    ["a relative path", "projects"],
    ["a relative path with a dot", "./projects"],
    ["another user's home", "~other/x"],
    ["a tilde followed by anything but a slash", "~x"],
    ["an empty path", ""],
    ["a NUL character", "/home/ada\u0000/x"],
    ["4,097 characters", `/${"a".repeat(4096)}`],
    ["a number", 42],
  ])("%s is invalid", (_, path) => {
    expect(clientPathSchema.safeParse(path).success).toBe(false);
  });

  test("4,096 characters are valid, counted as code points", () => {
    expect(clientPathSchema.safeParse(`/${"a".repeat(4095)}`).success).toBe(true);
    expect(clientPathSchema.safeParse(`/${"🐋".repeat(4095)}`).success).toBe(true);
    expect(clientPathSchema.safeParse(`/${"🐋".repeat(4096)}`).success).toBe(false);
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

  test("hidden is a boolean", () => {
    expect(foldersListParamsSchema.safeParse({ hidden: "yes" }).success).toBe(false);
    expect(foldersListParamsSchema.safeParse({ hidden: 1 }).success).toBe(false);
  });
});

describe("projects.rename params", () => {
  const rename = (name: unknown) => projectsRenameParamsSchema.safeParse({ id, name });

  test("the name is trimmed", () => {
    expect(rename("  Payments  ")).toEqual({ success: true, data: { id, name: "Payments" } });
  });

  test("a name of 1 to 100 characters, counted as code points, is valid", () => {
    expect(rename("a").success).toBe(true);
    expect(rename("n".repeat(100)).success).toBe(true);
    expect(rename("🐋".repeat(100)).success).toBe(true);
    expect(rename(` ${"n".repeat(100)} `).success).toBe(true);
  });

  test.each([
    ["an empty name", ""],
    ["only white space", "   "],
    ["101 characters", "n".repeat(101)],
    ["101 whales", "🐋".repeat(101)],
    ["a line feed", "Pay\nments"],
    ["a tab", "Pay\tments"],
    ["a NUL character", "Pay\u0000ments"],
    ["a DEL character", "Pay\u007fments"],
    ["a C1 control character", "Pay\u0085ments"],
    ["a number", 7],
  ])("%s is invalid", (_, name) => {
    expect(rename(name).success).toBe(false);
  });

  test("the id has 1 to 200 characters", () => {
    expect(projectsRenameParamsSchema.safeParse({ id: "", name: "a" }).success).toBe(false);
    expect(projectsRenameParamsSchema.safeParse({ id: "i".repeat(201), name: "a" }).success).toBe(
      false,
    );
    expect(projectsRenameParamsSchema.safeParse({ name: "a" }).success).toBe(false);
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
    expect(projectsRenameResultSchema.parse({ project: { ...project, icon: "x" } })).toEqual({
      project,
    });
  });

  test("a listing needs every field but project, and parent may be null", () => {
    const listing: Record<string, unknown> = {
      path: "/",
      parent: null,
      home: "/root",
      entries: [],
      truncated: false,
    };
    expect(foldersListResultSchema.safeParse(listing).success).toBe(true);
    for (const field of ["path", "parent", "home", "entries", "truncated"]) {
      const broken = { ...listing };
      delete broken[field];
      expect(foldersListResultSchema.safeParse(broken).success, field).toBe(false);
    }
    for (const field of ["name", "git", "link", "readable"]) {
      const entry: Record<string, unknown> = { name: "a", git: false, link: false, readable: true };
      delete entry[field];
      expect(
        foldersListResultSchema.safeParse({ ...listing, entries: [entry] }).success,
        field,
      ).toBe(false);
    }
  });
});

describe("the project kind", () => {
  const entity = (data: Record<string, unknown>) => ({ kind: "project", id, seq: 2, data });

  test("unknown fields of a project's data are dropped", () => {
    expect(entityListSchema.parse([entity({ ...project, trusted: true, icon: "x" })])).toEqual([
      { kind: "project", id, seq: 2, data: { name: "api", path: "/home/ada/code/api" } },
    ]);
  });

  test("a name has 1 to 100 characters, and a path 1 to 4,096", () => {
    const valid = (data: Record<string, unknown>) =>
      entityListSchema.parse([entity(data)]).length === 1;
    expect(valid({ name: "n".repeat(100), path: "/" })).toBe(true);
    expect(valid({ name: "n".repeat(101), path: "/" })).toBe(false);
    expect(valid({ name: "", path: "/" })).toBe(false);
    expect(valid({ name: "a", path: `/${"p".repeat(4095)}` })).toBe(true);
    expect(valid({ name: "a", path: `/${"p".repeat(4096)}` })).toBe(false);
    expect(valid({ name: "a", path: "" })).toBe(false);
    expect(valid({ name: "a" })).toBe(false);
    expect(valid({ path: "/" })).toBe(false);
  });
});

describe("the method table and examples", () => {
  test("the three methods are in the table, with their schemas", () => {
    expect(methods["folders.list"].params).toBe(foldersListParamsSchema);
    expect(methods["folders.list"].result).toBe(foldersListResultSchema);
    expect(methods["projects.add"].params).toBe(projectsAddParamsSchema);
    expect(methods["projects.add"].result).toBe(projectsAddResultSchema);
    expect(methods["projects.rename"].params).toBe(projectsRenameParamsSchema);
    expect(methods["projects.rename"].result).toBe(projectsRenameResultSchema);
  });

  test("the examples hold a truncated listing, a listing of /, projects and each refusal", () => {
    expect(methodExamples["folders.list"].result).toContainEqual(
      expect.objectContaining({ truncated: true }),
    );
    expect(methodExamples["folders.list"].result).toContainEqual(
      expect.objectContaining({ path: "/", parent: null }),
    );
    expect(methodExamples["directory.subscribe"].result).toContainEqual(
      expect.objectContaining({
        entities: expect.arrayContaining([expect.objectContaining({ kind: "project" })]) as unknown,
      }),
    );
    expect(eventExamples["directory.changed"]).toContainEqual(
      expect.objectContaining({
        entities: [expect.objectContaining({ kind: "project" })],
      }),
    );
    const codes = messageExamples.reply.flatMap((reply) => {
      const error = (reply as { error?: { code: string } }).error;
      return error ? [error.code] : [];
    });
    for (const code of Object.values(errorCode)) expect(codes, code).toContain(code);
  });

  test("an entry's path is the listing's path, a slash and its name, with no doubled slash", () => {
    expect(entryPath("/home/ada", "code")).toBe("/home/ada/code");
    expect(entryPath("/", "home")).toBe("/home");
  });
});
