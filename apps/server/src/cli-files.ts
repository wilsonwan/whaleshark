import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { isSystemError } from "./exit.ts";
import {
  maxImageBytes,
  maxMessageAttachmentBytes,
  maxMessageAttachments,
} from "@whaleshark/protocol";
import { programBeside } from "./paths.ts";
import type { SDKSessionInfo, SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import type { CheckOptions, CliOptions } from "./adapter.ts";
import { ClaudeCodeMapping } from "./claude-code-mapping.ts";
import { piModelId } from "./pi-models.ts";
import { PiTurn } from "./pi-turn.ts";
import { piSessionFolder, validSessionId } from "./pi-program.ts";
import { fields } from "./usage/native-log.ts";
import { textParts, transcript, type CliConversation } from "./cli-conversations.ts";

const headerBytes = 8192;
const historyBytes = 2 * 1024 * 1024;
const pictureBytes =
  Math.min(
    4 * Math.ceil(maxImageBytes / 3) * maxMessageAttachments,
    4 * Math.ceil((maxMessageAttachmentBytes + 2 * maxMessageAttachments) / 3),
  ) + headerBytes;
export async function lines(path: string, limit: number, tail?: "pi" | "claude") {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) return;
    let start = tail ? Math.max(0, info.size - limit) : 0;
    const earliest = Math.max(0, start - pictureBytes);
    if (start) {
      const block = Buffer.alloc(Math.min(start, 256 * 1024));
      while (start > earliest) {
        const size = Math.min(block.length, start - earliest);
        const { bytesRead } = await file.read(block, 0, size, start - size);
        if (bytesRead !== size) return;
        start -= size;
        if (block.subarray(0, size).includes("\n")) {
          if (start < headerBytes && earliest === 0) start = 0;
          break;
        }
      }
    }
    const data = Buffer.alloc(tail ? info.size - start : Math.min(info.size, limit));
    const { bytesRead } = await file.read(data, 0, data.length, start);
    const cutoff = Math.max(0, bytesRead - limit);
    const first = cutoff ? data.lastIndexOf("\n", cutoff - 1) + 1 : 0;
    const text = data.toString("utf8", first, bytesRead);
    const rows = path.endsWith(".json") ? [text] : text.split("\n");
    function isHistory(record: Record<string, unknown>) {
      if (tail === "claude")
        return (
          record.type === "user" ||
          record.type === "assistant" ||
          (record.type === "system" && record.subtype === "compact_boundary")
        );
      return record.type === "compaction" || record.message !== undefined;
    }
    let cut = start > 0 || first > 0;
    if (!start && first) {
      cut = data
        .toString("utf8", 0, first)
        .split("\n")
        .some((line) => {
          if (!line) return false;
          try {
            return isHistory(fields(JSON.parse(line)));
          } catch {
            return false;
          }
        });
    }
    if (start + bytesRead < info.size) rows.pop();
    const records = [];
    for (const [index, row] of rows.entries()) {
      if (!row || (index === 0 && start && !first)) continue;
      try {
        const record = fields(JSON.parse(row));
        if (index === 0 && first < cutoff) {
          const { role, content } = fields(record.message);
          if (
            role !== "user" ||
            !Array.isArray(content) ||
            !content.some((part) => fields(part).type === "image")
          ) {
            cut ||= isHistory(record);
            continue;
          }
        }
        records.push(record);
      } catch {
        continue;
      }
    }
    return {
      records,
      updated: Math.floor(info.mtimeMs),
      cut,
      partial: start + bytesRead < info.size,
    };
  } finally {
    await file.close();
  }
}

export async function lastTurnContext(path: string, signal: AbortSignal) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) return;
    const parts: Buffer[] = [];
    for (let end = info.size; end > 0;) {
      signal.throwIfAborted();
      const chunk = Buffer.alloc(Math.min(end, 64 * 1024));
      end -= chunk.length;
      const { bytesRead } = await file.read(chunk, 0, chunk.length, end);
      if (bytesRead !== chunk.length) return;
      let stop = chunk.length;
      while (stop > 0 || end === 0) {
        const newline = stop ? chunk.lastIndexOf(10, stop - 1) : -1;
        parts.push(chunk.subarray(newline + 1, stop));
        if (newline < 0 && end > 0) break;
        const line = parts.length === 1 ? parts[0]! : Buffer.concat(parts.reverse());
        parts.length = 0;
        if (line.includes('"turn_context"')) {
          try {
            const row = fields(JSON.parse(line.toString()));
            if (row.type === "turn_context") return fields(row.payload);
          } catch {
            // Codex may still be writing the last line.
          }
        }
        if (newline < 0) break;
        stop = newline;
      }
    }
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
  const {
    sessions,
    messages: history,
    cut,
  } = await new Promise<{
    cut: boolean;
    sessions: (SDKSessionInfo | undefined)[];
    messages: (SessionMessage & { timestamp: unknown })[];
  }>((resolve, reject) => {
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", () => reject(new Error("Claude Code stopped reading conversations.")));
  }).finally(() => {
    signal.removeEventListener("abort", stop);
    stop();
  });
  const dir = join(env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), ".claude"), "sessions");
  const live = new Map<number, string>();
  for (const name of await readdir(dir).catch(() => [])) {
    signal.throwIfAborted();
    if (!/^\d+\.json$/u.test(name)) continue;
    const record = (await lines(join(dir, name), headerBytes).catch(() => undefined))?.records[0];
    if (
      typeof record?.pid === "number" &&
      name === record.pid + ".json" &&
      typeof record.sessionId === "string"
    )
      live.set(record.pid, record.sessionId);
  }
  const rows: CliConversation[] = [];
  for (const info of sessions) {
    if (!info?.cwd || info.archived || typeof info.summary !== "string") continue;
    const row: CliConversation = {
      folder: info.cwd,
      sessions: live,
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
      for (const entry of history) {
        sink.at(entry.timestamp);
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
          if (
            typeof message.model === "string" &&
            message.model &&
            message.model !== "<synthetic>"
          ) {
            row.model = message.model;
            const effort =
              message.effort ?? message.effortLevel ?? fields(message.output_config).effort;
            row.thinkingLevel = typeof effort === "string" ? effort : undefined;
          }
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

type PiChoice = Pick<CliConversation, "model" | "thinkingLevel">;

function updateChoice(choice: PiChoice, record: Record<string, unknown>) {
  if (record.type === "thinking_level_change" && typeof record.thinkingLevel === "string")
    choice.thinkingLevel = record.thinkingLevel;
  const message = fields(record.message);
  if (record.type === "model_change")
    choice.model = piModelId({ provider: record.provider, id: record.modelId }) ?? choice.model;
  else if (message.role === "assistant")
    choice.model = piModelId({ provider: message.provider, id: message.model }) ?? choice.model;
}

async function piChoice(path: string, signal: AbortSignal) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) return;
    const choices = new Map<string, PiChoice>();
    let choice: PiChoice = {};
    for await (const line of file.readLines({ signal, autoClose: false })) {
      let record;
      try {
        record = fields(JSON.parse(line));
      } catch {
        continue;
      }
      if (typeof record.id === "string" && "parentId" in record) {
        choice = typeof record.parentId === "string" ? { ...choices.get(record.parentId) } : {};
        choices.set(record.id, choice);
      }
      updateChoice(choice, record);
    }
    return choice;
  } finally {
    await file.close();
  }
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
          const log = head.partial ? await lines(path, historyBytes, "pi").catch(unreadable) : head;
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
            log: path,
            folder: header.cwd,
            title,
            updated: head.updated,
          };
          if (reference || !first) {
            const sink = transcript(clean);
            const turn = new PiTurn(1, sink);
            for (const record of branch) {
              const message = fields(record.message);
              sink.at(message.timestamp ?? record.timestamp);
              if (record.type === "compaction") turn.compactEnd("auto", record, false, undefined);
              if (reference) updateChoice(row, record);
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
            if (reference) {
              if (log.cut && (!row.model || !row.thinkingLevel))
                Object.assign(row, await piChoice(path, signal));
              row.items = items;
            }
          }
          rows.push(row);
        }),
      );
    }
  }
  await scan(root, false);
  return rows;
}
