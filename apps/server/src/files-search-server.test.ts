import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { missingGitMessage } from "./git-run.ts";
import {
  commitAll,
  initRepository,
  pathWith,
  testGitEnvironment,
  write,
  writeGitWrapper,
  type GitEnvironment,
} from "./git-test-support.ts";
import {
  addProject,
  connect,
  folder,
  refusal,
  root,
  start,
  startSession,
  useSessionServers,
} from "./test-session-server.ts";
import { withTimeout, type ProtocolClient, type ServerProcess } from "./test-support.ts";

vi.setConfig({ testTimeout: 120_000 });

const serverEnvironment = { GIT_CONFIG_NOSYSTEM: "1" };

type Target = { project: string } | { session: string };

const search = (client: ProtocolClient, target: Target, query = "needle", extra = {}) =>
  client.client.call("files.search", { target, query, ...extra } as never);

function repository(): GitEnvironment {
  const env = testGitEnvironment(root);
  initRepository(env, folder);
  write(folder, "tracked.txt", "a needle here\n");
  write(folder, "sub/deeper.txt", "second\nthe needle\n");
  commitAll(env, folder);
  write(folder, "untracked.txt", "needle first\n");
  return env;
}

const found = {
  files: [
    {
      path: "sub/deeper.txt",
      lines: [{ line: 2, text: "the needle", cut: "none", column: 4, length: 6 }],
      more: 0,
    },
    {
      path: "tracked.txt",
      lines: [{ line: 1, text: "a needle here", cut: "none", column: 2, length: 6 }],
      more: 0,
    },
    {
      path: "untracked.txt",
      lines: [{ line: 1, text: "needle first", cut: "none", column: 0, length: 6 }],
      more: 0,
    },
  ],
  complete: true,
  skipped: 0,
};

function slowGrep(env: GitEnvironment) {
  const bin = join(root, "bin");
  const hold = join(root, "hold");
  const release = join(root, "release");
  const held = join(root, "held");
  mkdirSync(held);
  writeGitWrapper(
    bin,
    env,
    `case "$*" in *" grep "*)
  if [ -e '${hold}' ]; then
    : > '${held}'/$$
    while [ ! -e '${release}' ] && kill -0 $PPID 2>/dev/null; do sleep 0.02; done
  fi;;
esac`,
  );
  const pids = () => readdirSync(held).map(Number);
  return {
    environment: { ...serverEnvironment, PATH: pathWith(env, bin) },
    hold: () => {
      rmSync(release, { force: true });
      for (const pid of pids()) rmSync(join(held, String(pid)));
      writeFileSync(hold, "");
    },
    release: () => writeFileSync(release, ""),
    stopHolding: () => rmSync(hold),
    held: async (count = 1) => {
      await vi.waitFor(() => expect(pids()).toHaveLength(count), { timeout: 20_000 });
      return pids();
    },
  };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function gone(pid: number): Promise<void> {
  await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 20_000 });
}

describe("files.search on the server", () => {
  useSessionServers("all");

  beforeAll(async () => {
    await start("sessions", serverEnvironment);
  });

  test("searches a project's folder and a session's, in a repository, with the same result, and refuses an id that does not exist and a bad query", async () => {
    repository();
    const client = await connect();
    const project = await addProject(client);
    const session = await startSession(client, "fake", project);
    expect(await search(client, { project })).toEqual(found);
    expect(await search(client, { session })).toEqual(found);
    expect(
      await search(client, { session }, "NEEDLE", { path: "sub", caseSensitive: false }),
    ).toEqual({
      files: [found.files[0]],
      complete: true,
      skipped: 0,
    });
    expect(await search(client, { project }, "absent")).toEqual({
      files: [],
      complete: true,
      skipped: 0,
    });
    const missing = "3b9e1f4a-0000-4000-8000-00000000beef";
    for (const target of [{ project: missing }, { session: missing }]) {
      const refused = await refusal(search(client, target));
      expect(refused.code).toBe(errorCode.notFound);
      expect(refused.message).not.toContain("beef");
    }
    expect(await refusal(search(client, { project }, "a(b", { regex: true }))).toEqual({
      code: errorCode.invalidParams,
      message: "The regular expression is not valid.",
    });
    for (const query of ["", "a\nb", "a\rb", "a\u0000b"]) {
      expect((await refusal(search(client, { project }, query))).code).toBe(
        errorCode.invalidParams,
      );
    }
  });
});

describe("files.search on the server while Git is held", () => {
  useSessionServers("all");

  let slow: ReturnType<typeof slowGrep>;
  let server: ServerProcess;
  let project: string;

  beforeAll(async () => {
    slow = slowGrep(repository());
    server = await start("sessions", slow.environment);
    project = await addProject(await connect());
  });

  beforeEach(() => slow.hold());

  test("a second search on the connection ends a slow first with superseded, its process is gone, and the second answers", async () => {
    const client = await connect();
    const first = refusal(search(client, { project }));
    const [pid] = await slow.held();
    expect(alive(pid!)).toBe(true);
    slow.stopHolding();
    const second = search(client, { project });
    expect(await withTimeout(first, 20_000, "the first search")).toEqual({
      code: errorCode.superseded,
      message: "A newer search replaced this one.",
    });
    expect(await withTimeout(second, 20_000, "the second search")).toEqual(found);
    await gone(pid!);
    expect(server.stderr()).not.toContain("superseded");
    expect(server.stderr()).not.toMatch(/files\.search.*failed/);
  });

  test("two connections searching at once do not end each other", async () => {
    const first = await connect();
    const second = await connect();
    const slowSearch = search(first, { project });
    const [pid] = await slow.held();
    slow.stopHolding();
    expect(await withTimeout(search(second, { project }), 20_000, "the other search")).toEqual(
      found,
    );
    expect(alive(pid!)).toBe(true);
    slow.release();
    expect(await withTimeout(slowSearch, 20_000, "the held search")).toEqual(found);
  });

  test("a connection closed during a search ends its Git process, and logs no failure", async () => {
    const closing = await connect();
    const other = await connect();
    void search(closing, { project }).catch(() => {});
    const [pid] = await slow.held();
    closing.socket.destroy();
    await gone(pid!);
    slow.stopHolding();
    expect(await search(other, { project })).toEqual(found);
    expect(server.stderr()).not.toMatch(/files\.search/);
  });
});

describe("files.search on a server without Git", () => {
  useSessionServers();

  test("a server whose PATH has no git answers git_unavailable, in a repository and in a plain folder, and logs no path", async () => {
    repository();
    const empty = join(root, "empty");
    mkdirSync(empty);
    const server = await start("sessions", { ...serverEnvironment, PATH: empty });
    const client = await connect();
    const project = await addProject(client);
    expect(await refusal(search(client, { project }))).toEqual({
      code: errorCode.gitUnavailable,
      message: missingGitMessage,
    });
    rmSync(join(folder, ".git"), { recursive: true });
    expect((await refusal(search(client, { project }))).code).toBe(errorCode.gitUnavailable);
    await server.waitForLog(
      /^files\.search .*git_unavailable.*$[\s\S]*^files\.search .*git_unavailable.*$/m,
    );
    const lines = server
      .stderr()
      .split("\n")
      .filter((line) => line.startsWith("files.search"));
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line).toMatch(
        new RegExp(
          `^files\\.search on project "${project}" failed with git_unavailable after \\d+ ms$`,
        ),
      );
    }
  });
});
