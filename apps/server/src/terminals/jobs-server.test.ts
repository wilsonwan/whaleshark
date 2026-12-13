import { existsSync, mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import {
  connect,
  dataDir,
  home,
  root,
  start,
  startSession,
  stop,
  timeline,
  useSessionServers,
} from "../test-session-server.ts";
import { terminalsSocketName } from "./host-protocol.ts";
import { writeTestShell } from "./test-shell.ts";
import { HostClient, startHost, until } from "./test-terminals.ts";

useSessionServers();

test("a client job survives a server process restart and reports with every client closed", async () => {
  const env = {
    HOME: home,
    PATH: "/usr/bin:/bin",
    SHELL: writeTestShell(join(root, "bin")),
    WHALESHARK_TERMINAL_HOST: "detached",
  };
  mkdirSync(dataDir, { mode: 0o700 });
  const socket = join(dataDir, terminalsSocketName);
  const host = startHost(dataDir, env);
  try {
    await until(() => existsSync(socket), "host socket");
    const first = await start("sessions", {
      SHELL: env.SHELL,
      WHALESHARK_TERMINAL_HOST: "detached",
    });
    const owner = await connect();
    const session = await startSession(owner);
    await owner.client.call("terminals.list", { watch: true });
    const { terminal } = await owner.client.call("terminals.create", {
      target: { session },
      cols: 80,
      rows: 24,
      job: "Tests",
    });
    expect(terminal).toMatchObject({ job: "Tests", startedBy: "user", name: "Terminal 1" });
    await owner.waitForEvent(
      (event) => event.name === "terminals.changed" && event.data.terminal.job === "Tests",
    );
    owner.close();
    await stop(first);
    const control = await HostClient.connect(socket);
    try {
      await control.result({
        op: "input",
        terminal: terminal.id,
        data: "colors\rexit 6\r",
        from: "user",
      });
      await control.waitForChange((t) => t.state === "exited");
    } finally {
      control.close();
    }
    const second = await start("sessions", {
      SHELL: env.SHELL,
      WHALESHARK_TERMINAL_HOST: "detached",
    });
    const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
    try {
      const delivered = db.prepare("SELECT told FROM terminal_jobs WHERE id=?");
      await until(() => delivered.get(terminal.id)?.told === 1, "delivery without clients");
    } finally {
      db.close();
    }
    const reopened = await connect();

    const reports = (await timeline(reopened, session)).filter((item) => item.kind === "user");
    expect(reports).toMatchObject([
      {
        automatic: "job-ended",
        automaticId: terminal.id,
        text: expect.stringContaining("exit code 6"),
      },
    ]);
    expect(JSON.stringify(reports)).toContain("red");

    await reopened.client.call("terminals.close", { terminal: terminal.id });
    await stop(second);
  } finally {
    host.kill();
    await until(() => host.exitCode !== null || host.signalCode !== null, "test host exit");
  }
}, 60000);
