import { parentPort, workerData } from "node:worker_threads";
import { homedir } from "node:os";
import { join } from "node:path";
import { lines } from "./cli-files.ts";
import {
  type SessionStoreEntry,
  getSessionInfo,
  getSessionMessages,
  listSessions,
} from "@anthropic-ai/claude-agent-sdk";

const { reference, historyBytes } = workerData as { reference?: string; historyBytes: number };
const sessions = reference
  ? [await getSessionInfo(reference)]
  : await listSessions({ includeProgrammatic: false });
const cwd = sessions[0]?.cwd;
let cut = false;
const times = new Map<string, unknown>();
async function tail(projectKey: string, id: string) {
  const root = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const path = join(root, "projects", projectKey, id + ".jsonl");
  const log = await lines(path, historyBytes, "claude");
  cut = log?.cut ?? false;
  for (const entry of log?.records ?? []) {
    if (typeof entry.uuid === "string") times.set(entry.uuid, entry.timestamp);
    if (entry.type === "system" && entry.subtype === "compact_boundary")
      entry.message = {
        subtype: entry.subtype,
        metadata: entry.compactMetadata ?? entry.compact_metadata,
      };
  }
  return (
    log?.records.filter((entry): entry is SessionStoreEntry => typeof entry.type === "string") ??
    null
  );
}
const messages =
  reference && cwd
    ? await getSessionMessages(reference, {
        dir: cwd,
        includeSystemMessages: true,
        sessionStore: {
          append: async () => {},
          load: ({ projectKey, sessionId }) => tail(projectKey, sessionId),
        },
      })
    : [];
parentPort!.postMessage({
  sessions,
  cut,
  messages: messages.map((message) => ({ ...message, timestamp: times.get(message.uuid) })),
});
