import { expect, test } from "vite-plus/test";
import { runPath } from "../apps/server/src/forge-runs-test-support";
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

test("the desktop creates an issue, comments once and requests a rerun of only failed jobs", async () => {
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
  } finally {
    desktop.close();
  }
}, 60000);
