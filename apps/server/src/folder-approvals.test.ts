import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vite-plus/test";
import { folderApprovalsFeature } from "@whaleshark/protocol";
import {
  addProject,
  connect,
  dataDir,
  folder,
  refusal,
  root,
  start,
  startSession,
  stop,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
} from "./test-session-server.ts";
import type { ProtocolClient } from "./test-support.ts";

useSessionServers();

const launch = () => start("opencode", { WHALESHARK_TERMINAL_HOST: "detached" });
const run = (client: ProtocolClient, session: string) =>
  turn(client, session, "ask-shell npm test");
const list = async (client: ProtocolClient, project?: string) =>
  (await client.client.call("folderApprovals.list", { project })).approvals;

async function approve(client: ProtocolClient, session: string) {
  const [{ request, details }] = await waitForOpenRequests(client, session);
  expect(details).toMatchObject({
    folderChoice: { id: "allow-folder", words: "Exactly npm test" },
  });
  const from = client.events.length;
  await client.client.call("sessions.answer", {
    session,
    request,
    answer: { kind: "approval", choice: "allow-folder" },
  });
  await waitForState(client, session, "done", from);
}

test("another session shares the folder grant across restart and sees a second client's revocation", async () => {
  const server = await launch();
  const phone = await connect();
  const project = await addProject(phone);
  const first = await startSession(phone, "opencode", project, "ask");
  expect(await run(phone, first)).toBe("needs-you");
  const old = await connect(undefined, folderApprovalsFeature);
  const [{ request }] = await waitForOpenRequests(old, first);
  expect((await refusal(list(old))).code).toBe("unsupported");
  expect((await refusal(old.client.call("folderApprovals.revoke", { ids: ["x"] }))).code).toBe(
    "unsupported",
  );
  expect(
    (
      await refusal(
        old.client.call("sessions.answer", {
          session: first,
          request,
          answer: { kind: "approval", choice: "allow-folder" },
        }),
      )
    ).code,
  ).toBe("not_allowed");
  await approve(phone, first);
  const [grant] = await list(phone);
  expect(grant).toMatchObject({
    agent: "opencode",
    path: folder,
    project,
    rule: { kind: "command", command: "npm test", ordinaryArguments: false },
  });
  const second = await startSession(phone, "opencode", project, "ask");
  expect(await run(phone, second)).toBe("done");
  await stop(server);
  await launch();
  const desktop = await connect();
  const other = await connect();
  expect(await run(other, second)).toBe("done");
  const path = join(root, "other", "project");
  mkdirSync(path, { recursive: true });
  const {
    project: { id },
  } = await desktop.client.call("projects.add", { path });
  await desktop.client.call("projects.setTrust", { project: id, trust: "trusted" });
  const elsewhere = await startSession(desktop, "opencode", id, "ask");
  expect(await run(desktop, elsewhere)).toBe("needs-you");
  await approve(desktop, elsewhere);
  const filtered = await list(desktop, id);
  expect(await list(other)).toEqual([...filtered, grant]);
  await desktop.client.call("folderApprovals.revoke", { ids: [grant.id] });
  expect(await run(other, second)).toBe("needs-you");
  await approve(other, second);
  await desktop.client.call("folderApprovals.revoke", { ids: [grant.id] });
  await desktop.client.call("folderApprovals.revoke", { ids: filtered.map((row) => row.id) });
  const active = await list(other);
  expect(active).toHaveLength(1);
  expect(active[0].id).not.toBe(grant.id);
  expect(active[0].project).toBe(project);
  expect(await run(other, second)).toBe("done");
  const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
  try {
    expect(
      db.prepare("SELECT id FROM folder_approvals WHERE revoked_at IS NOT NULL").all(),
    ).toHaveLength(2);
  } finally {
    db.close();
  }
}, 60_000);
