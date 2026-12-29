import { callFailure } from "./test-support.ts";
import { bestEffort } from "./best-effort.ts";
import { spawnSync } from "node:child_process";
import {
  closeSync,
  constants,
  mkdirSync,
  openSync,
  renameSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { databaseFileName } from "./database.ts";
import { privateFileServer } from "./files-private-test-support.ts";
import { commitAll, initRepository, testGitEnvironment, write } from "./git-test-support.ts";
import { privateRoot } from "./private-folders.ts";
import {
  pingDuringReads,
  addProject,
  connect,
  dataDir,
  folder,
  home,
  refusal,
  root,
  start,
  startSession,
  useSessionServers,
} from "./test-session-server.ts";
import { withTimeout, type ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 120_000 });

const serverEnvironment = { GIT_CONFIG_NOSYSTEM: "1" };
const hasMkfifo = spawnSync("sh", ["-c", "command -v mkfifo"]).status === 0;

type Target = { project: string } | { session: string };

const list = (client: ProtocolClient, target: Target, path?: string) =>
  client.client.call("files.list", (path === undefined ? { target } : { target, path }) as never);

const read = (client: ProtocolClient, target: Target, path: string, offset?: number) =>
  client.client.call(
    "files.read",
    (offset === undefined ? { target, path } : { target, path, offset }) as never,
  );

const projectAt = async (client: ProtocolClient, path: string) =>
  (await client.client.call("projects.add", { path })).project.id;

describe("files.list and files.read in private folders", () => {
  useSessionServers();

  const outside = (request: Promise<unknown>) =>
    expect(request).rejects.toMatchObject({ code: errorCode.outsideFolder });

  test("lists and reads a nested file before and after loading the stored project", async () => {
    const server = await privateFileServer();
    const { project, session, path } = await server.start();
    write(path, "docs/plan.md", "Friday");
    const check = async () => {
      for (const target of [{ project }, { session }]) {
        expect(await server.call("files.list", { target })).toMatchObject({
          path: "",
          entries: [{ name: "docs", kind: "folder" }],
        });
        expect(await server.call("files.list", { target, path: "docs" })).toMatchObject({
          path: "docs",
          entries: [{ name: "plan.md", kind: "file", size: 6 }],
        });
        expect(await server.call("files.read", { target, path: "docs/plan.md" })).toMatchObject({
          content: { kind: "text", text: "Friday" },
        });
      }
    };
    await check();
    await server.restart();
    await check();
  });

  test("refuses links to a neighbour, server data and ordinary outside files", async () => {
    const server = await privateFileServer();
    const { project, session, path } = await server.start();
    const other = await server.start();
    write(other.path, "other.txt", "Next door");
    write(dataDir, "secrets/key", "Example");
    write(folder, "outside.txt", "Outside");
    symlinkSync(other.path, join(path, "next"));
    symlinkSync(dataDir, join(path, "data"));
    symlinkSync(join(dataDir, databaseFileName), join(path, "database"));
    symlinkSync(folder, join(path, "away"));
    for (const target of [{ project }, { session }]) {
      for (const path of ["next", "data", "away"])
        await outside(server.call("files.list", { target, path }));
      for (const path of ["next/other.txt", "database", "data/secrets/key", "away/outside.txt"])
        await outside(server.call("files.read", { target, path }));
    }
  });

  test.each(["private", "ordinary"])(
    "refuses a private root replaced by a link to another %s folder",
    async (kind) => {
      const server = await privateFileServer();
      const { project, session, path } = await server.start();
      const destination = kind === "private" ? (await server.start()).path : folder;
      write(destination, "plan.md", "Outside");
      renameSync(path, path + "-saved");
      symlinkSync(destination, path);
      for (const target of [{ project }, { session }]) {
        await outside(server.call("files.list", { target }));
        await outside(server.call("files.read", { target, path: "plan.md" }));
      }
    },
  );

  test("even the exact private path gives no access to an ordinary project", async () => {
    const server = await privateFileServer();
    const { project } = await server.call("projects.add", { path: folder });
    const { session } = await server.call("sessions.start", { project: project.id, agent: "test" });
    const path = join(privateRoot(dataDir), project.id);
    write(path, "plan.md", "No owner");
    renameSync(folder, folder + "-saved");
    symlinkSync(path, folder);
    for (const target of [{ project: project.id }, { session: session.id }]) {
      await outside(server.call("files.list", { target }));
      await outside(server.call("files.read", { target, path: "plan.md" }));
    }
  });

  test("an enclosing project still omits the data folder and its private files", async () => {
    const server = await privateFileServer();
    const { path } = await server.start();
    write(path, "plan.md", "Private");
    write(root, "plan.md", "Public");
    const { project } = await server.call("projects.add", { path: root });
    const target = { project: project.id };
    const { entries } = await server.call("files.list", { target });
    expect(entries.map((entry) => entry.name)).not.toContain("data");
    const found = await server.call("files.find", { target, query: "plan" });
    expect(found.paths).toEqual(["plan.md"]);
    await outside(server.call("files.list", { target, path: "data" }));
  });
});

describe("files.list and files.read on the server", () => {
  useSessionServers("all");

  beforeAll(async () => {
    await start("sessions", serverEnvironment);
  });

  test("list and read a project's folder and a session's, with the same results, and an id that does not exist is not found, with no id in the message", async () => {
    const env = testGitEnvironment(root);
    initRepository(env, folder);
    write(folder, ".gitignore", "*.log\n");
    write(folder, "src/app.ts", "export const app = 1;\n");
    commitAll(env, folder);
    write(folder, "debug.log", "trace\n");
    const client = await connect();
    const project = await addProject(client);
    const session = await startSession(client, "fake", project);

    const byProject = await list(client, { project });
    expect(await list(client, { session })).toEqual(byProject);
    expect(byProject).toEqual({
      path: "",
      entries: [
        { name: "src", kind: "folder" },
        { name: ".gitignore", kind: "file", size: 6 },
        { name: "debug.log", kind: "file", size: 6, ignored: true },
      ],
      truncated: false,
      total: 4,
      complete: true,
      unlisted: 0,
      ignored: "marked",
    });
    expect(await list(client, { session }, "src")).toMatchObject({
      path: "src",
      entries: [{ name: "app.ts", kind: "file", size: 22 }],
    });

    for (const target of [{ project }, { session }]) {
      expect(await read(client, target, "src/app.ts")).toMatchObject({
        size: 22,
        start: 0,
        next: null,
        content: { kind: "text", text: "export const app = 1;\n" },
      });
    }
    const missing = "3b9e1f4a-0000-4000-8000-00000000beef";
    for (const target of [{ project: missing }, { session: missing }]) {
      for (const refused of [
        await refusal(list(client, target)),
        await refusal(read(client, target, "a.txt")),
      ]) {
        expect(refused.code).toBe(errorCode.notFound);
        expect(refused.message).not.toContain("beef");
      }
    }
  });

  test.skipIf(!hasMkfifo)(
    `a named pipe is not a file, and another connection's ping is answered meanwhile${hasMkfifo ? "" : " (skipped: mkfifo is not on the PATH)"}`,
    async () => {
      const pipeFolder = join(root, "pipe");
      mkdirSync(pipeFolder);
      const pipe = join(pipeFolder, "events.fifo");
      expect(spawnSync("mkfifo", [pipe]).status).toBe(0);
      const caller = await connect();
      const bystander = await connect();
      const project = await projectAt(caller, pipeFolder);
      try {
        const [refused] = await withTimeout(
          Promise.all([
            refusal(read(caller, { project }, "events.fifo")),
            bystander.client.call("ping", {}),
          ]),
          5000,
          "the read of a named pipe and the bystander's ping",
        );
        expect(refused).toEqual({
          code: errorCode.notAFile,
          message: "This is not a regular file, so it cannot be shown.",
        });
        expect(await list(caller, { project })).toMatchObject({
          entries: [{ name: "events.fifo", kind: "other" }],
        });
      } finally {
        bestEffort(() => {
          closeSync(openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK));
        });
      }
    },
  );
});

describe("files.read under load", () => {
  useSessionServers();

  test("100 reads at once each get a page or files_busy, while another connection's ping is answered", async () => {
    const bytes = 256 * 1024;
    write(folder, "load.txt", "x".repeat(bytes));
    await start("count-reads", serverEnvironment);
    const caller = await connect();
    const bystander = await connect();
    const project = await addProject(caller);

    const count = 100;
    let pending = count;
    const reads = Array.from({ length: count }, (_, index) =>
      read(caller, { project }, "load.txt", index % 8)
        .then(
          (result) => ({ result }),
          (error: unknown) => ({ code: callFailure(error).code }),
        )
        .finally(() => {
          pending--;
        }),
    );
    const ping = pingDuringReads(bystander);
    const serve = async () => {
      while (pending) await ping();
    };
    const [outcomes] = await withTimeout(
      Promise.all([Promise.all(reads), serve()]),
      60_000,
      "the 100 reads",
    );
    for (const outcome of outcomes) {
      if ("code" in outcome) expect(outcome.code).toBe(errorCode.filesBusy);
      else expect(outcome.result.size).toBe(bytes);
    }
    const successful = outcomes.filter((result) => "result" in result).length;
    expect(await ping()).toBe(successful);
    const yielded = statSync(join(home, "yielded"), { throwIfNoEntry: false })?.size ?? 0;
    expect(yielded, "reads that yielded between open and the first page").toBe(successful);
    expect(outcomes.filter((outcome) => "code" in outcome).length).toBeLessThanOrEqual(28);
  });
});
