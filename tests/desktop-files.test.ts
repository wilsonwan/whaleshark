import { realpathSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, test } from "vite-plus/test";
import { parseVersion, compareVersions, formatVersion } from "../apps/server/src/agent-versions";
import { minimumGitVersion } from "../apps/server/src/git-run";
import {
  commitAll,
  git,
  initRepository,
  testGitEnvironment,
  write,
} from "../apps/server/src/git-test-support";
import {
  connectProtocolClient,
  killStartedServers,
  removeIsolatedEnvironment,
  startTestServer,
  temporaryFolder,
  type ProtocolClient,
} from "../apps/server/src/test-support";
import { createFilesServerSource } from "../apps/web/src/files/server-source";
import type { Outcome } from "../apps/web/src/sessions/project-actions";
import { connectDesktop, live, type Desktop } from "./desktop-support";

afterAll(removeIsolatedEnvironment);
function value<T>(outcome: Outcome<T>) {
  if (!outcome.ok) throw Error(outcome.failure.message);
  return outcome.value;
}
test("browse, find, search and recheck a session file through the desktop connection", async () => {
  const folder = await temporaryFolder();
  let desktop: Desktop | undefined;
  let client: ProtocolClient | undefined;
  try {
    const root = realpathSync(folder.path);
    const env = testGitEnvironment(root);
    try {
      const version = parseVersion(git(env, root, "--version"));
      if (!version || compareVersions(version, minimumGitVersion) < 0) throw Error("Old Git");
    } catch (cause) {
      throw Error(`The Files test requires Git ${formatVersion(minimumGitVersion)} or newer.`, {
        cause,
      });
    }
    const work = join(root, "project");
    const dataDir = join(root, "data");
    const socket = join(dataDir, "server.sock");
    initRepository(env, work);
    const path = "src/long.txt";
    const text = "a regular line\n".repeat(71000) + "find this phrase\n";
    write(work, path, text);
    commitAll(env, work);
    const server = startTestServer("sessions", ["run", "--data-dir", dataDir], {
      env: { HOME: env.HOME, GIT_CONFIG_NOSYSTEM: "1" },
    });
    await server.waitForLog(/^Listening on /m);
    client = await connectProtocolClient(socket);
    const { project } = await client.client.call("projects.add", { path: work });
    await client.client.call("projects.setTrust", { project: project.id, trust: "trusted" });
    const {
      session: { id },
    } = await client.client.call("sessions.start", { project: project.id, agent: "fake" });
    desktop = connectDesktop(socket);
    await live(desktop);
    const files = createFilesServerSource(desktop.server);
    expect(value(await files.list(id)).entries).toMatchObject([{ kind: "folder", name: "src" }]);
    expect(value(await files.list(id, "src")).entries).toMatchObject([
      { kind: "file", name: "long.txt", size: text.length },
    ]);
    const first = value(await files.read(id, path, 0));
    expect(first.next).toBeGreaterThan(0);
    const last = value(await files.read(id, path, first.next!));
    expect(last.next).toBeNull();
    if (first.content.kind !== "text" || last.content.kind !== "text") throw Error("Expected text");
    expect(first.content.text + last.content.text).toBe(text);
    expect(value(await desktop.source.findFiles({ session: id }, "long")).paths).toEqual([path]);
    expect(
      value(await files.search(id, "phrase", { regex: false, caseSensitive: true })).files,
    ).toMatchObject([{ path, lines: [{ line: 71001, column: 10 }] }]);
    write(work, path, "new text");
    const changed = value(await files.read(id, path, 0, first.version));
    expect(changed.version).not.toBe(first.version);
    expect(changed.content).toEqual({ kind: "text", text: "new text" });
  } finally {
    desktop?.close();
    client?.close();
    killStartedServers();
    await folder.remove();
  }
}, 120000);
