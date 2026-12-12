import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { LineSplitter } from "../apps/server/src/agent-process.ts";
import { serverArgs, socketPathFor } from "../apps/server/src/paths.ts";
import {
  connectProtocolClient,
  temporaryFolder,
  withTimeout,
  type ProtocolClient,
} from "../apps/server/src/test-support.ts";
import type { TimelineItem } from "../packages/protocol/src/index.ts";

export const prompts = [
  "Reply with the single word ok.",
  "Run the command `cat notes.txt`, then reply with one word.",
  "Write the numbers from 1 to 300, one per line, and nothing else.",
  "Use apply_patch, not a shell command, to change the word two to kumquat in notes.txt, editing only that file, then reply with one word.",
  "Reply with the word you changed in the file, and nothing else.",
];

export async function configDigest(home: string): Promise<string> {
  const hash = createHash("sha256");
  for (const file of ["opencode.json", "opencode.jsonc"]) {
    try {
      const data = await readFile(join(home, ".config", "opencode", file));
      hash.update(file).update(createHash("sha256").update(data).digest());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return hash.digest("hex");
}

export async function services(proc: string): Promise<string[]> {
  const ids: string[] = [];
  for (const id of await readdir(proc)) {
    if (!/^\d+$/.test(id)) continue;
    try {
      const name = await readFile(join(proc, id, "comm"), "utf8");
      if (!name.startsWith("opencode")) continue;
      const args = (await readFile(join(proc, id, "cmdline"), "utf8")).split("\0");
      if (args.includes("serve") && args.includes("--service")) ids.push(id);
    } catch (error) {
      if (!["ENOENT", "ESRCH", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? ""))
        throw error;
    }
  }
  return ids.sort();
}

export function observations(text: string): string[] {
  const counts = new Map<string, number>();
  for (const line of text.split("\n")) {
    const match =
      /^\S+ \S+ OpenCode (dropped [a-z.-]{1,64}|(?:GET|POST|DELETE) \/api\/[a-zA-Z0-9_/-]+)(?: |\?|$)/.exec(
        line,
      );
    if (!match) continue;
    const name = match[1].replace(/\/ses_[^/]+/, "/{id}");
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return Array.from(counts, ([name, count]) => name + " × " + count);
}

export function passed(index: number, items: TimelineItem[], file: string): boolean {
  const reply = items
    .map((item) => (item.kind === "agent" ? item.text : ""))
    .join("")
    .trim()
    .toLowerCase();
  switch (index) {
    case 0:
      return reply === "ok";
    case 1:
      return items.some(
        (item) =>
          item.kind === "tool" &&
          item.status === "done" &&
          item.tool.kind === "command" &&
          item.tool.exitCode === 0 &&
          item.tool.command.includes("cat notes.txt"),
      );
    case 2:
      return (
        reply !== "" && items.some((item) => item.kind === "turn-end" && item.outcome === "stopped")
      );
    case 3:
      return (
        file === "one\nkumquat\nthree\n" &&
        items.some(
          (item) =>
            item.kind === "tool" &&
            item.status === "done" &&
            item.tool.kind === "edit" &&
            item.tool.changes.some((change) => change.hunks?.length),
        )
      );
    default:
      return reply === "kumquat";
  }
}

async function runTurn(
  connection: ProtocolClient,
  session: string,
  index: number,
): Promise<TimelineItem[]> {
  const { client, events } = connection;
  const before = (await client.call("timeline.fetch", { session })).items.at(-1)?.seq ?? 0;
  events.length = 0;
  await client.call("sessions.send", { session, text: prompts[index] });
  const settled = () =>
    events.some(
      (event) =>
        event.name === "directory.changed" &&
        event.data.entities.some(
          (entity) =>
            entity.kind === "session" &&
            entity.id === session &&
            ["done", "error", "stopped"].includes(entity.data.state),
        ),
    );
  if (index === 2) {
    await connection.waitForEvent(
      (event) =>
        settled() ||
        (event.name === "timeline.changed" &&
          event.data.items.some((item) => item.kind === "agent" && !!item.text)),
      180_000,
    );
    if (!settled()) await withTimeout(client.call("sessions.stop", { session }), 6000, "stop");
  }
  await connection.waitForEvent(settled, 180_000);
  return (await client.call("timeline.fetch", { session })).items.filter(
    (item) => item.seq > before,
  );
}

export async function runOpenCodeCheck(): Promise<number> {
  const before = await services("/proc");
  const digest = await configDigest(homedir());
  const root = await temporaryFolder();
  const project = join(root.path, "project");
  const file = join(project, "notes.txt");
  const dataDir = join(root.path, "data");
  let session: string | undefined;
  let history: TimelineItem[] = [];
  let ok = true;
  let listeners = 0;
  const result = (name: string, success: boolean) => {
    console.log((success ? "PASS " : "FAIL ") + name);
    if (!success) ok = false;
  };
  console.log("Service before " + (before.join(", ") || "absent"));
  try {
    await mkdir(project);
    await writeFile(file, "one\ntwo\nthree\n");
    for (const round of [[0, 1, 2, 3], [4]]) {
      const child = spawn(process.execPath, serverArgs(["run", "--data-dir", dataDir]), {
        env: { ...process.env, WHALESHARK_TERMINAL_HOST: "detached" },
        stdio: ["ignore", "ignore", "pipe"],
      });
      const exit = once(child, "exit");
      let connection: ProtocolClient | undefined;
      try {
        const ready = new Promise<void>((resolve) => {
          const lines = new LineSplitter(
            4096,
            (line) => {
              if (line.startsWith("Listening on ")) resolve();
              const version = /^Starting OpenCode (\d+\.\d+\.\d+) /.exec(line);
              if (version) console.log("OpenCode " + version[1]);
              const match =
                /^OpenCode process (\d+) listening on (http:\/\/127\.0\.0\.1:\d+) /.exec(line);
              if (match) {
                listeners++;
                result(
                  "private server " + match[2] + " (PID " + match[1] + ")",
                  !before.includes(match[1]),
                );
              }
            },
            () => {},
          );
          child.stderr.setEncoding("utf8").on("data", (chunk: string) => lines.push(chunk));
        });
        await withTimeout(ready, 15000, "server startup");
        connection = await connectProtocolClient(socketPathFor(dataDir));
        const { client } = connection;
        await client.call("directory.subscribe", {});
        if (!session) {
          const { project: added } = await client.call("projects.add", { path: project });
          await client.call("projects.setTrust", { project: added.id, trust: "trusted" });
          session = (
            await client.call("sessions.start", {
              project: added.id,
              agent: "opencode",
              mode: "full-access",
            })
          ).session.id;
        }
        const { items } = await client.call("timeline.subscribe", { session });
        if (round[0] === 4)
          result("history after restart", JSON.stringify(history) === JSON.stringify(items));
        for (const index of round) {
          const current = await runTurn(connection, session, index);
          const failure = current.find(
            (item) => item.kind === "turn-end" && item.outcome === "failed",
          );
          const label = ["reply", "command", "stop", "edit", "resume"][index];
          result(label, !failure && passed(index, current, await readFile(file, "utf8")));
          if (failure?.kind === "turn-end" && failure.outcome === "failed") {
            console.log(
              (failure.error ?? "OpenCode reported an error.")
                .slice(0, 2000)
                .replace(/[\r\n]/g, " "),
            );
            return 1;
          }
        }
        history = (await client.call("timeline.fetch", { session })).items;
      } finally {
        connection?.close();
        child.kill("SIGTERM");
        await withTimeout(exit, 15000, "server shutdown");
      }
    }
  } catch (error) {
    result(error instanceof Error ? error.message.slice(0, 300) : "OpenCode check", false);
  } finally {
    try {
      const after = await services("/proc");
      console.log("Service after " + (after.join(", ") || "absent"));
      result("service unchanged", before.join() === after.join());
      result("private listeners", listeners >= 2);
      result("global configuration unchanged", digest === (await configDigest(homedir())));
      for (const name of ["agents.log.1", "agents.log"]) {
        const log = await readFile(join(dataDir, "logs", name), "utf8").catch(() => "");
        for (const line of observations(log)) console.log(line);
      }
    } finally {
      await root.remove();
    }
  }
  return ok ? 0 : 1;
}
