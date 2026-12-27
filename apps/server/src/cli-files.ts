import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { isSystemError } from "./exit.ts";
import { programBeside } from "./paths.ts";
import type { SDKSessionInfo, SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import type { CheckOptions, CliOptions } from "./adapter.ts";
import { ClaudeCodeMapping } from "./claude-code-mapping.ts";
import { PiTurn } from "./pi-turn.ts";
import { piSessionFolder, validSessionId } from "./pi-program.ts";
import { fields } from "./usage/native-log.ts";
import { textParts, transcript, type CliConversation } from "./cli-conversations.ts";

const headerBytes = 8192;
const historyBytes = 2 * 1024 * 1024;
export async function lines(path: string, limit: number, tail = false) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) return;
    const data = Buffer.alloc(Math.min(info.size, limit));
    const start = tail ? info.size - data.length : 0;
    const { bytesRead } = await file.read(data, 0, data.length, start);
    const rows = data.toString("utf8", 0, bytesRead).split("\n");
    if (start) rows.shift();
    if (start + bytesRead < info.size) rows.pop();
    const records = [];
    for (const row of rows) {
      if (!row) continue;
      try {
        records.push(fields(JSON.parse(row)));
      } catch {
        continue;
      }
    }
    return {
      records,
      updated: Math.floor(info.mtimeMs),
      cut: start > 0,
      partial: start + bytesRead < info.size,
    };
  } finally {
    await file.close();
  }
}

export async function claudeCli(
  { clean, env, signal }: CheckOptions,
  reference?: string,
): Promise<CliConversation[]> {
  const worker = new Worker(programBeside(import.meta.url, "claude-cli-program"), {
    env,
    workerData: { reference, historyBytes },
  });
  const stop = () => void worker.terminate();
  signal.addEventListener("abort", stop, { once: true });
  const { sessions, messages: history } = await new Promise<{
    sessions: (SDKSessionInfo | undefined)[];
    messages: SessionMessage[];
  }>((resolve, reject) => {
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", () => reject(new Error("Claude Code stopped reading conversations.")));
  }).finally(() => {
    signal.removeEventListener("abort", stop);
    stop();
  });
  const rows: CliConversation[] = [];
  for (const info of sessions) {
    if (!info?.cwd || info.archived || typeof info.summary !== "string") continue;
    const row: CliConversation = {
      folder: info.cwd,
      reference: info.sessionId,
      title: info.summary,
      updated: info.lastModified,
    };
    if (reference) {
      const sink = transcript(clean);
      const mapping = new ClaudeCodeMapping({
        ...sink,
        replayingHistory: true,
        init: () => undefined,
        startupFailed: () => {},
        consumed: () => {},
        commands: () => {},
        compactionStarting: () => {},
        compactionEnded: () => {},
      });
      const cut = (info.fileSize ?? 0) > historyBytes;
      for (const entry of history) {
        const message = fields(entry.message);
        if (entry.type === "system" && message.subtype === "compact_boundary") {
          const meta = fields(message.metadata);
          mapping.message({
            type: "system",
            subtype: "compact_boundary",
            compact_metadata: {
              trigger: meta.trigger,
              pre_tokens: meta.preTokens ?? meta.pre_tokens,
              post_tokens: meta.postTokens ?? meta.post_tokens,
            },
          });
        } else if (entry.type === "user") {
          sink.user(message.content);
          mapping.message(entry);
        } else if (entry.type === "assistant") {
          const content =
            typeof message.content === "string"
              ? [{ type: "text", text: message.content }]
              : message.content;
          mapping.message({
            ...entry,
            message: { ...message, id: message.id ?? entry.uuid, content },
          });
        }
      }
      mapping.turnEndedWithoutResult();
      row.items = sink.items(cut);
    }
    rows.push(row);
  }
  return rows;
}

function piBranch(records: Record<string, unknown>[]) {
  const leaf = records.findLast((row) => typeof row.id === "string" && "parentId" in row);
  if (!leaf) return records;
  let id = leaf.id;
  const branch = [];
  for (let i = records.length - 1; i >= 0 && typeof id === "string"; i--) {
    const row = records[i]!;
    if (row.id !== id) continue;
    branch.push(row);
    id = row.parentId;
  }
  return branch.reverse();
}

export async function piCli({ clean, env, signal, onReadError }: CliOptions, reference?: string) {
  const root = piSessionFolder(env);
  const rows: CliConversation[] = [];
  function unreadable(error: unknown) {
    if (!isSystemError(error) || error.code !== "ENOENT") onReadError?.();
    return undefined;
  }
  async function scan(dir: string, nested: boolean) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(unreadable);
    if (!entries) return;
    for (let i = 0; i < entries.length; i += 16) {
      signal.throwIfAborted();
      await Promise.all(
        entries.slice(i, i + 16).map(async (entry) => {
          const path = join(dir, entry.name);
          if (!nested && entry.isDirectory()) return scan(path, true);
          if (!entry.isFile() || !entry.name.endsWith(".jsonl")) return;
          const head = await lines(path, headerBytes).catch(unreadable);
          const header = head?.records[0];
          if (
            !head ||
            header?.type !== "session" ||
            typeof header.cwd !== "string" ||
            !validSessionId(header.id) ||
            !/^[\w-]+$/u.test(header.id) ||
            (reference && header.id !== reference)
          )
            return;
          const log = head.partial ? await lines(path, historyBytes, true).catch(unreadable) : head;
          if (!log) return;
          const branch = piBranch(log.records);
          const users = branch
            .map((r) => fields(r.message))
            .filter((message) => message.role === "user");
          if (!users.length && !log.cut) return;
          const first = users
            .map((message) => textParts(message.content))
            .find((text) => text.trim());
          const title = first && first.length <= headerBytes ? first : "Pi conversation";
          const row: CliConversation = {
            reference: header.id,
            folder: header.cwd,
            title,
            updated: head.updated,
          };
          if (reference || !first) {
            const sink = transcript(clean);
            const turn = new PiTurn(1, sink);
            for (const record of branch) {
              if (record.type === "compaction") turn.compactEnd("auto", record, false, undefined);
              const message = fields(record.message);
              if (message.role === "user") sink.user(message.content);
              if (message.role === "assistant") {
                if (Array.isArray(message.content))
                  for (const [contentIndex, block] of message.content.map(fields).entries()) {
                    const event =
                      block.type === "toolCall"
                        ? { type: "toolcall_end", toolCall: block }
                        : block.type === "text" || block.type === "thinking"
                          ? { type: block.type + "_end", content: block[block.type] }
                          : undefined;
                    if (event)
                      turn.event({
                        type: "message_update",
                        assistantMessageEvent: { contentIndex, ...event },
                      });
                  }
                turn.event({ type: "message_end", message: { stopReason: "stop", ...message } });
              }
              if (message.role === "toolResult")
                turn.event({ type: "tool_execution_end", ...message, result: message });
            }
            const items = sink.items(log.cut);
            if (!items.length) return;
            if (reference) row.items = items;
          }
          rows.push(row);
        }),
      );
    }
  }
  await scan(root, false);
  return rows;
}
