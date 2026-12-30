import { existsSync } from "node:fs";
import { join } from "node:path";
import { thinkingLevelIdSchema } from "@whaleshark/protocol";
import { realpath } from "node:fs/promises";
import { isInside } from "./folders.ts";
import { conversationRoot } from "./usage/native.ts";
import { lastTurnContext } from "./cli-files.ts";
import type { CheckOptions, CliOptions } from "./adapter.ts";
import { transcript, type CliConversation } from "./cli-conversations.ts";
import { CodexReplyTooLarge } from "./codex-rpc.ts";
import { OpenCodeReplyTooLarge } from "./opencode-http.ts";
import { CodexMapping } from "./codex-mapping.ts";
import { codexMarks } from "./codex-marks.ts";
import { isolatedCodex } from "./codex-models.ts";
import { threadIdPattern } from "./codex-requests.ts";
import type { CodexProgram } from "./codex.ts";
import { OpenCodeTurn } from "./opencode-mapping.ts";
import { openCodeModelId, withListingServer } from "./opencode-models.ts";
import type { OpenCodeProgram } from "./opencode-process.ts";
import type { SessionClock } from "./timeline.ts";
import { fields } from "./usage/native-log.ts";

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

async function history(
  limit: number,
  read: (limit: number, cursor?: string) => Promise<unknown>,
  replay: (rows: Record<string, unknown>[]) => ReturnType<typeof transcript>,
) {
  let items: CliConversation["items"] = [];
  let cursor: string | undefined;
  const seen = new Set<string>();
  for (;;) {
    let page;
    try {
      page = fields(await read(limit, cursor));
    } catch (error) {
      if (
        limit === 1 ||
        !(error instanceof CodexReplyTooLarge || error instanceof OpenCodeReplyTooLarge)
      )
        throw error;
      limit = Math.max(1, Math.floor(limit / 4));
      continue;
    }
    const next = page.nextCursor ?? fields(page.cursor).next;
    const more = typeof next === "string" && !!next;
    const stop = more && (seen.has(next) || seen.size >= 300);
    const sink = replay(array(page.data).reverse().map(fields));
    items = sink.items(stop, items, more);
    if (!more || stop || items[0]?.kind === "notice") return items;
    seen.add(next);
    cursor = next;
  }
}

async function pages(
  read: (cursor?: string) => Promise<unknown>,
  next: (page: Record<string, unknown>) => unknown,
) {
  const seen = new Set<string>();
  const rows: unknown[] = [];
  let cursor: string | undefined;
  do {
    const page = fields(await read(cursor));
    rows.push(...array(page.data));
    const after = next(page);
    if (typeof after !== "string" || !after || seen.has(after)) break;
    seen.add(after);
    cursor = after;
  } while (seen.size < 100);
  return rows;
}

export function codexCli(
  program: CodexProgram,
  options: CheckOptions,
  clock: SessionClock,
  reference?: string,
) {
  return isolatedCodex(program, options, clock, "conversations", async (rpc) => {
    const threads = reference
      ? [fields(await rpc.request("thread/read", { threadId: reference }, 10000)).thread]
      : await pages(
          (cursor) =>
            rpc.request(
              "thread/list",
              { sourceKinds: ["cli"], sortKey: "updated_at", limit: 100, cursor },
              10000,
            ),
          (p) => p.nextCursor,
        );
    const rows: CliConversation[] = [];
    for (const thread of threads.map(fields)) {
      const { id, cwd, updatedAt } = thread;
      const title =
        [thread.name, thread.preview].find(
          (value): value is string =>
            typeof value === "string" && !!value.trim() && !codexMarks(value),
        ) ?? "Codex conversation";
      if (
        thread.source !== "cli" ||
        thread.ephemeral ||
        thread.parentThreadId ||
        typeof id !== "string" ||
        !threadIdPattern.test(id) ||
        typeof cwd !== "string" ||
        typeof updatedAt !== "number"
      )
        continue;
      const row: CliConversation = {
        reference: id,
        title,
        folder: cwd,
        updated: updatedAt * 1000,
        active: ["active", "idle"].includes(String(fields(thread.status).type)) || undefined,
      };
      if (reference === id) {
        if (typeof thread.model === "string") row.model = thread.model;
        if (typeof thread.reasoningEffort === "string") row.thinkingLevel = thread.reasoningEffort;
        if (
          (!row.model || !row.thinkingLevel) &&
          typeof thread.path === "string" &&
          thread.path.endsWith(".jsonl")
        ) {
          const root = await realpath(conversationRoot("codex", options.env)).catch(
            () => undefined,
          );
          const path = await realpath(thread.path).catch(() => undefined);
          if (root && path && isInside(path, root)) {
            const context = await lastTurnContext(path, options.signal).catch(() => undefined);
            if (!row.model && typeof context?.model === "string") row.model = context.model;
            if (context && context.model === row.model && typeof context.effort === "string")
              row.thinkingLevel ??= context.effort;
          }
        }
        row.items = await history(
          12,
          (limit, cursor) =>
            rpc.request(
              "thread/turns/list",
              { threadId: id, limit, cursor, sortDirection: "desc", itemsView: "full" },
              10000,
            ),
          (rows) => {
            const sink = transcript(options.clean);
            for (const turn of rows) {
              if (typeof turn.id !== "string") continue;
              const items = array(turn.items).map(fields);
              const historyChildren = new Set(
                items
                  .filter((item) => item.type === "subAgentActivity")
                  .map((item) => item.agentThreadId),
              );
              const mapping = new CodexMapping({ ...sink, historyChildren });
              mapping.threadOpened(id, thread.model);
              mapping.turnStarting();
              mapping.turnStarted(turn.id);
              for (const item of items) {
                if (typeof item.startedAtMs === "number") sink.at(item.startedAtMs);
                else sink.at(item.createdAt ?? item.timestamp, 1000);
                if (item.type === "userMessage") sink.user(item.content, { turnId: turn.id });
                else
                  mapping.notification("item/completed", { threadId: id, turnId: turn.id, item });
              }
              mapping.notification("turn/completed", {
                threadId: id,
                turn: { id: turn.id, status: turn.status ?? "completed" },
              });
            }
            return sink;
          },
        );
      }
      rows.push(row);
    }
    return rows;
  });
}

export function openCodeCli(
  program: OpenCodeProgram,
  options: CliOptions,
  clock: SessionClock,
  reference?: string,
) {
  return withListingServer(program, options, clock, async ({ http }) => {
    const sessions = reference
      ? [fields(await http.get("/session/" + reference)).data]
      : await pages(
          (cursor) =>
            http.get(cursor ? "/session?cursor=" + encodeURIComponent(cursor) : "/session"),
          (p) => fields(p.cursor).next,
        );
    const rows: CliConversation[] = [];
    for (const session of sessions.map(fields)) {
      const { id, title } = session;
      const folder = fields(session.location).directory;
      const { updated, busy } = fields(session.time);
      if (
        typeof id !== "string" ||
        !/^ses_[\w-]+$/u.test(id) ||
        session.parentID ||
        typeof title !== "string" ||
        typeof folder !== "string" ||
        typeof updated !== "number"
      )
        continue;
      const row: CliConversation = {
        reference: id,
        title,
        folder,
        updated,
        active: busy ? true : undefined,
      };
      if (reference === id) {
        row.model = openCodeModelId(session.model);
        const variant = fields(session.model).variant;
        if (typeof variant === "string") row.thinkingLevel = variant;
        row.items = await history(
          40,
          (limit, cursor) =>
            http.get(
              "/session/" +
                id +
                "/message?" +
                (cursor ? "cursor=" + encodeURIComponent(cursor) : "order=desc") +
                "&limit=" +
                limit,
            ),
          (rows) => {
            const sink = transcript(options.clean);
            if (!row.model) {
              const last = rows.findLast(
                (message) => message.type === "assistant" && openCodeModelId(message.model),
              );
              row.model = openCodeModelId(last?.model);
              const level = fields(last?.model).variant;
              if (typeof level === "string") row.thinkingLevel = level;
            }
            for (const message of rows) {
              sink.at(fields(message.time).created);
              if (message.type === "user") sink.user(message.text, { files: array(message.files) });
              if (message.type === "assistant" || message.type === "compaction")
                new OpenCodeTurn(sink).rebuild([message]);
            }
            return sink;
          },
        );
        const project = options.project;
        if (
          row.model &&
          project?.trusted &&
          (options.env.OPENCODE_CONFIG_CONTENT ||
            ["opencode.json", "opencode.jsonc", ".opencode"].some((name) =>
              existsSync(join(project.folder, name)),
            ))
        ) {
          row.offered = options.clean.whole(row.model) === row.model;
          if (!row.offered) row.model = undefined;
          row.thinkingLevel = thinkingLevelIdSchema.safeParse(row.thinkingLevel).data;
          if (
            row.thinkingLevel === "default" ||
            (row.thinkingLevel && options.clean.whole(row.thinkingLevel) !== row.thinkingLevel)
          )
            row.thinkingLevel = undefined;
        }
      }
      rows.push(row);
    }
    return rows;
  });
}
