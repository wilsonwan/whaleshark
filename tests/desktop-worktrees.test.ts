import { realpathSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, test } from "vite-plus/test";
import {
  commitAll,
  initRepository,
  testGitEnvironment,
  write,
} from "../apps/server/src/git-test-support";
import {
  killStartedServers,
  removeIsolatedEnvironment,
  startTestServer,
  temporaryFolder,
} from "../apps/server/src/test-support";
import { connectDesktop, live, until, type Desktop } from "./desktop-support";

afterAll(removeIsolatedEnvironment);

test("a session starts on its own branch and stays in the directory after removal", async () => {
  const folder = await temporaryFolder();
  let desktop: Desktop | undefined;
  try {
    const root = realpathSync(folder.path);
    const env = testGitEnvironment(root);
    const repo = join(root, "project");
    const data = join(root, "data");
    try {
      initRepository(env, repo);
    } catch (cause) {
      throw new Error("The worktree test needs Git 2.34.0 or newer.", { cause });
    }
    write(repo, "notes", "One");
    commitAll(env, repo);
    const server = startTestServer("sessions", ["run", "--data-dir", data], {
      env: { HOME: env.HOME!, GIT_CONFIG_NOSYSTEM: "1" },
    });
    await server.waitForLog(/^Listening on /m);
    desktop = connectDesktop(join(data, "server.sock"));
    await live(desktop);
    const { source } = desktop;
    const added = await source.addProject(repo);
    if (!added.ok) throw new Error(added.failure.message);
    const project = added.value.id;
    expect(await source.setProjectTrust(project, "trusted")).toMatchObject({ ok: true });
    const bases = await source.listBases(project);
    if (!bases.ok) throw new Error(bases.failure.message);
    expect(bases.value.current.branch).toBe("main");
    const start = await source.startSession({
      project,
      agent: "fake",
      mode: null,
      model: null,
      thinkingLevel: null,
      text: "default",
      worktree: { base: { kind: "current" } },
    });
    if (start.outcome !== "started") throw new Error(start.failure.message);
    const session = () => source.getState()?.sessions.find((s) => s.id === start.session);
    await until(
      () => session()?.worktree?.state === "ready" && session()?.state === "done",
      "the worktree and completed first turn",
    );
    expect(session()?.worktree?.branch).toBe("whaleshark/default");
    const check = await source.checkWorktree(start.session);
    if (!check.ok) throw new Error(check.failure.message);
    expect(check.value.present).toBe(true);
    expect(
      await source.removeWorktree(start.session, check.value.fingerprint, false),
    ).toMatchObject({ ok: true, value: { removed: true } });
    await until(() => session()?.worktree?.state === "removed", "the same session after removal");
  } finally {
    desktop?.close();
    killStartedServers();
    await folder.remove();
  }
}, 120_000);
