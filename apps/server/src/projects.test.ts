import {
  encodeMessage,
  maxFrameLength,
  type DirectoryChanged,
  type Entity,
} from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { Directory } from "./directory.ts";
import { MethodError } from "./method-error.ts";
import { fallbackProjectName, maxProjects, projectName, Projects } from "./projects.ts";
import { memoryDatabase, setupConnection, setupHandlers } from "./test-connection.ts";

function setup(limit = maxProjects) {
  const db = memoryDatabase();
  const directory = new Directory();
  const logs: string[] = [];
  const changes: DirectoryChanged[] = [];
  directory.subscribe(undefined, (change) => changes.push(change));
  const projects = new Projects({ db, directory, log: (line) => logs.push(line), limit });
  return { db, directory, logs, changes, projects };
}

function refusal(run: () => unknown): { code: string; message: string } {
  try {
    run();
  } catch (error) {
    if (error instanceof MethodError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("It was not refused");
}

describe("a project's name", () => {
  test.each([
    ["/home/ada/code/api", "api"],
    ["/", "/"],
    ["/srv/  spaced  ", "spaced"],
    ["/srv/tab\there", "tab here"],
    ["/srv/line\nfeed", "line feed"],
    ["/srv/\u0001\u0002", fallbackProjectName],
    ["/srv/ ", fallbackProjectName],
    ["/srv/🐋", "🐋"],
  ])("%j is named %j", (path, name) => {
    expect(projectName(path)).toBe(name);
  });

  test("a long name is cut to 100 characters, counted as code points, and trimmed again", () => {
    expect(projectName(`/srv/${"🐋".repeat(150)}`)).toBe("🐋".repeat(100));
    expect(projectName(`/srv/${"a".repeat(99)} b`)).toBe("a".repeat(99));
  });
});

describe("projects", () => {
  test("an add stores the project and puts it in the directory as one change", () => {
    const { db, projects, changes, logs } = setup();
    const project = projects.add("/home/ada/code/api");
    expect(project).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
      name: "api",
      path: "/home/ada/code/api",
    });
    expect(db.prepare("SELECT id, name, path FROM projects").all()).toEqual([{ ...project }]);
    expect(changes).toEqual([
      {
        epoch: expect.any(String) as string,
        previous: 0,
        seq: 1,
        entities: [
          {
            kind: "project",
            id: project.id,
            seq: 1,
            data: { name: "api", path: "/home/ada/code/api" },
          },
        ],
      },
    ]);
    expect(logs).toEqual([`Added the project ${project.id} at "/home/ada/code/api"`]);
  });

  test("the same path twice is refused, and two projects may share a name", () => {
    const { projects } = setup();
    projects.add("/a/api");
    projects.add("/b/api");
    expect(refusal(() => projects.add("/a/api"))).toEqual({
      code: "already_added",
      message: "/a/api is already the project api",
    });
    expect(projects.size).toBe(2);
  });

  test("past the limit an add is refused", () => {
    const { projects, directory } = setup(2);
    projects.add("/one");
    projects.add("/two");
    expect(refusal(() => projects.add("/three"))).toMatchObject({ code: "too_many_projects" });
    expect(directory.seq).toBe(2);
  });

  test("the production limit is 1,000", () => {
    expect(maxProjects).toBe(1000);
  });

  test("a rename changes the name as one change with the whole entity, and the same name changes nothing", () => {
    const { projects, changes, logs } = setup();
    const project = projects.add("/code/api");
    expect(projects.rename(project.id, "Payments")).toEqual({ ...project, name: "Payments" });
    expect(changes.at(-1)?.entities).toEqual([
      { kind: "project", id: project.id, seq: 2, data: { name: "Payments", path: "/code/api" } },
    ]);
    expect(projects.rename(project.id, "Payments")).toEqual({ ...project, name: "Payments" });
    expect(changes).toHaveLength(2);
    expect(logs.at(-1)).toBe(`Renamed the project ${project.id}`);
    expect(logs).toHaveLength(2);
    expect(refusal(() => projects.rename("nobody", "x"))).toEqual({
      code: "not_found",
      message: 'No project has the id "nobody"',
    });
  });

  test("a change that fails in the database leaves the directory unchanged", () => {
    const { db, projects, directory } = setup();
    const project = projects.add("/code/api");
    db.exec(`
      CREATE TEMP TRIGGER refuse_insert BEFORE INSERT ON projects BEGIN SELECT RAISE(ABORT, 'disk full'); END;
      CREATE TEMP TRIGGER refuse_update BEFORE UPDATE ON projects BEGIN SELECT RAISE(ABORT, 'disk full'); END;
    `);
    expect(() => projects.add("/code/web")).toThrow(/disk full/);
    expect(() => projects.rename(project.id, "Payments")).toThrow(/disk full/);
    expect(directory.seq).toBe(1);
    expect(projects.at("/code/web")).toBeUndefined();
    expect(db.isTransaction).toBe(false);
    expect(db.prepare("SELECT name FROM projects").all()).toEqual([{ name: "api" }]);
  });

  test("loading puts every stored project in the directory, in the order they were added", () => {
    const { db, projects } = setup();
    const added = ["/z", "/a", "/m"].map((path) => projects.add(path));
    const directory = new Directory();
    directory.put({ kind: "machine", id: "m1", data: { name: "workstation" } });
    const loaded = new Projects({ db, directory, log: () => {}, limit: maxProjects });
    loaded.load();
    const { result } = directory.subscribe(undefined, () => {});
    expect(result.entities).toEqual([
      { kind: "machine", id: "m1", seq: 1, data: { name: "workstation" } },
      ...added.map((project, index) => ({
        kind: "project",
        id: project.id,
        seq: index + 2,
        data: { name: project.name, path: project.path },
      })),
    ]);
    expect(loaded.at("/a")?.id).toBe(added[1]?.id);
  });
});

describe("the handlers", () => {
  test("a failed commit gives internal, and the directory is unchanged", async () => {
    const db = memoryDatabase();
    const directory = new Directory();
    const handlers = setupHandlers({ db, directory, home: "/", dataDir: "/nonexistent" });
    const client = setupConnection({ handlers, directory });
    client.hello();
    db.exec(
      "CREATE TEMP TRIGGER refuse BEFORE INSERT ON projects BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    client.request(1, "projects.add", { path: "/" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(client.sent).toContainEqual({
      type: "reply",
      id: 1,
      error: { code: "internal", message: "The method projects.add failed in the server" },
    });
    expect(directory.seq).toBe(0);
  });

  test("a refusal is no failure: it is not logged", () => {
    const client = setupConnection();
    client.hello();
    client.request(1, "projects.rename", { id: "nobody", name: "x" });
    expect(client.sent).toContainEqual({
      type: "reply",
      id: 1,
      error: { code: "not_found", message: 'No project has the id "nobody"' },
    });
    expect(client.logs).toEqual([]);
  });
});

describe("the largest directory the rules allow", () => {
  /**
   * A real path of 4,095 bytes, the most Linux allows, made of one character between slashes,
   * each part at most 255 bytes.
   */
  function longestPath(character: string): string {
    let path = "";
    while (Buffer.byteLength(path) < 4095) {
      const room = Math.min(4095 - Buffer.byteLength(path) - 1, 255);
      const part = character.repeat(Math.floor(room / Buffer.byteLength(character)));
      if (part === "") break;
      path += `/${part}`;
    }
    return path;
  }

  /** The reply to `directory.subscribe` with the machine and 1,000 projects on these paths. */
  function snapshot(character: string): Uint8Array {
    const path = longestPath(character);
    const entities: Entity[] = [
      {
        kind: "machine",
        id: "5f0c2a8e-7d41-4b6a-9e3c-1a2b3c4d5e6f",
        seq: Number.MAX_SAFE_INTEGER,
        data: { name: "🐋".repeat(255) },
      },
    ];
    for (let index = 0; index < maxProjects; index++) {
      entities.push({
        kind: "project",
        id: `3b9e1f4a-62c8-4d0e-a7b5-${String(index).padStart(12, "0")}`,
        seq: Number.MAX_SAFE_INTEGER,
        // A name of 100 characters of four bytes each, the widest a name can be in JSON.
        data: { name: "🐋".repeat(100), path },
      });
    }
    return encodeMessage({
      type: "reply",
      id: Number.MAX_SAFE_INTEGER,
      result: {
        epoch: "e".repeat(100),
        seq: Number.MAX_SAFE_INTEGER,
        reset: true,
        entities,
      },
    });
  }

  test("1,000 projects on the longest paths of the characters that take most room in JSON fit in one frame", () => {
    // Without control characters, `"` and a backslash take most room in JSON: two bytes for one.
    for (const character of ["\\", '"', "🐋"]) {
      expect(Buffer.byteLength(longestPath(character))).toBeGreaterThan(4000);
      expect(snapshot(character).length, character).toBeLessThan(maxFrameLength);
    }
  });

  test("paths made of control characters, which the rules refuse, would not fit", () => {
    expect(() => snapshot("\u0001")).toThrow(RangeError);
  });
});
