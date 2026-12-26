import { expect, test } from "vite-plus/test";
import { runPath, detail, path, run } from "../apps/server/src/forge-runs-test-support";
import {
  answers,
  changes,
  creation,
  hostile,
  issue,
  issues,
  login,
  marked,
  other,
  repository,
} from "../apps/server/src/forge-write-test-support";
import { prepare } from "../apps/server/src/pull-request-test-support";
import {
  addProject,
  connect,
  root,
  socketPath,
  start,
  useSessionServers,
} from "../apps/server/src/test-session-server";
import { connectDesktop, live } from "./desktop-support";

useSessionServers();

test("the desktop creates an issue, comments once, reruns failed jobs and lets a fork run start", async () => {
  const { gh, env } = prepare();
  gh.answer({}, answers);
  await start("sessions", { ...env, TMPDIR: root, WHALESHARK_TERMINAL_HOST: "detached" });
  const project = await addProject(await connect());
  const desktop = connectDesktop(socketPath);
  try {
    await live(desktop);
    const forge = desktop.source.forge(project);
    const destination = { repository, login };
    const created = await forge.createIssue({ ...destination, ...creation });
    if (!created.ok) throw Error(created.failure.message);
    expect(created.value.issue.number).toBe(42);
    expect(
      await forge.addComment({ ...destination, number: created.value.issue.number, body: hostile }),
    ).toMatchObject({ ok: true, value: { comment: { body: marked, fromApp: true } } });
    expect(await forge.rerunRun({ ...destination, run: "97", failedOnly: true })).toMatchObject({
      ok: true,
      value: { run: { id: "97", number: 45, attempt: 2 } },
    });
    const { parent, ...fields } = creation;
    expect(parent).toBe(7);
    expect(changes(gh)).toEqual([
      { method: "POST", endpoint: issues, body: fields },
      { method: "POST", endpoint: other + "/sub_issues", body: { sub_issue_id: issue.id } },
      {
        method: "POST",
        endpoint: "graphql",
        body: {
          query: expect.stringContaining("mutation AddComment"),
          variables: { input: { subjectId: issue.node_id, body: marked } },
        },
      },
      { method: "POST", endpoint: runPath + "/rerun-failed-jobs", body: null },
    ]);
    expect(gh.api().filter((call) => call.args[1] === runPath)).toHaveLength(1);
    const fork = { full_name: "bay/widget" };
    gh.answer(
      {},
      {
        ...answers,
        ...detail,
        [runPath]: { json: { ...run, conclusion: "action_required", head_repository: fork } },
        [path + "/pulls/42"]: {
          json: {
            number: 42,
            state: "open",
            user: { login: "bay" },
            head: { repo: fork, sha: run.head_sha },
            changed_files: 1,
          },
        },
        [path + "/pulls/42/files?per_page=100&page=1"]: {
          json: [
            {
              filename: ".github/workflows/build.yml",
              status: "added",
              additions: 1,
              deletions: 0,
            },
          ],
        },
        ["POST " + runPath + "/approve"]: { status: 201, json: {} },
      },
    );
    const shown = await forge.run({ run: "97", refresh: true });
    if (!shown.ok) throw Error(shown.failure.message);
    expect(shown.value.run.approval).toEqual({
      login: "bay",
      fork: "bay/widget",
      number: 42,
      files: [".github/workflows/build.yml"],
    });
    expect(
      await forge.approveRun({ ...destination, run: "97", headCommit: shown.value.run.headCommit }),
    ).toMatchObject({ ok: true });
    expect(changes(gh).at(-1)).toEqual({
      method: "POST",
      endpoint: runPath + "/approve",
      body: null,
    });
  } finally {
    desktop.close();
  }
}, 60000);
