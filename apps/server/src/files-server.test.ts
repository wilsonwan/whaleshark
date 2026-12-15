import { callFailure } from "./test-support.ts";
import { bestEffort } from "./best-effort.ts";
import { spawnSync } from "node:child_process";
import { closeSync, constants, openSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { commitAll, initRepository, testGitEnvironment, write } from "./git-test-support.ts";
import {
  pingDuringReads,
  addProject,
  connect,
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

useSessionServers();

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

describe("files.list and files.read on the server", () => {
  test("list and read a project's folder and a session's, with the same results", async () => {
    const env = testGitEnvironment(root);
    initRepository(env, folder);
    write(folder, ".gitignore", "*.log\n");
    write(folder, "src/app.ts", "export const app = 1;\n");
    commitAll(env, folder);
    write(folder, "debug.log", "trace\n");
    await start("sessions", serverEnvironment);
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
  });

  test("an id that does not exist and a removed folder are not found, with no id or path in the message", async () => {
    write(folder, "a.txt", "a\n");
    await start("sessions", serverEnvironment);
    const client = await connect();
    const session = await startSession(client);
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

    rmSync(folder, { recursive: true });
    for (const refused of [
      await refusal(list(client, { session })),
      await refusal(read(client, { session }, "a.txt")),
    ]) {
      expect(refused).toEqual({
        code: errorCode.notFound,
        message: "The working folder no longer exists.",
      });
    }
  });

  test.skipIf(!hasMkfifo)(
    `a named pipe is not a file, and another connection's ping is answered meanwhile${hasMkfifo ? "" : " (skipped: mkfifo is not on the PATH)"}`,
    async () => {
      const pipe = join(folder, "events.fifo");
      expect(spawnSync("mkfifo", [pipe]).status).toBe(0);
      await start("sessions", serverEnvironment);
      const caller = await connect();
      const bystander = await connect();
      const project = await addProject(caller);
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
