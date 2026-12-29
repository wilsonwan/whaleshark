import { createHash, randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  itemContentSchema,
  maxTitleLength,
  maxImageBytes,
  maxMessageAttachments,
  maxFrameLength,
  realPathSchema,
  sessionTitleSchema,
  type ItemContent,
  type Result,
} from "@whaleshark/protocol";
import type { AgentAdapter, AdapterEvent, CliOptions } from "./adapter.ts";
import type { AgentModels } from "./agent-models.ts";
import type { TextCleaner } from "./clean-text.ts";
import { closed } from "./timeline.ts";
import { jsonBytes, keepEnd } from "./item-size.ts";
import { holdsControlCharacter } from "./folders.ts";
import { MethodError } from "./method-error.ts";
import { checkMs } from "./agent-checks.ts";
import { active, cliProcesses } from "./cli-processes.ts";
import { fields } from "./usage/native-log.ts";

export const cliImages = Symbol("images");
type Picture = { data: string; linesAfter: number };
type CliItem = ItemContent & { time: number; [cliImages]?: Picture[] };

function prompt(parts: unknown[]) {
  const images: Picture[] = [];
  const words: string[] = [];
  let lines = 0;
  for (const value of parts) {
    const part = fields(value);
    if (part.type === "text" && typeof part.text === "string" && part.text) {
      words.push(part.text);
      lines += part.text.split("\n").length;
      continue;
    }
    const uri = part.url ?? part.uri;
    const inline = typeof uri === "string" && /^data:image\/[^;,]+;base64,/iu.test(uri);
    if (
      !inline &&
      part.type !== "image" &&
      part.type !== "localImage" &&
      !(typeof part.mime === "string" && part.mime.startsWith("image/"))
    )
      continue;
    words.push("Image");
    lines++;
    if (images.length === maxMessageAttachments) continue;
    const data = inline ? uri.slice(uri.indexOf(",") + 1) : (part.data ?? fields(part.source).data);
    if (typeof data === "string" && data && data.length <= 4 * Math.ceil(maxImageBytes / 3))
      images.push({ data, linesAfter: lines });
  }
  for (const image of images) image.linesAfter = lines - image.linesAfter;
  return { text: words.join("\n"), images };
}

export interface CliConversation {
  reference: string;
  folder: string;
  title: string;
  updated: number;
  active?: boolean;
  log?: string;
  sessions?: Map<number, string>;
  items?: CliItem[];
  model?: string;
  thinkingLevel?: string;
  offered?: boolean;
}

export function textParts(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .map(fields)
    .filter((p) => p.type === "text" && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n");
}

export function transcript(clean: TextCleaner) {
  const historyLimit = 512 * 1024;
  const itemLimit = 128 * 1024;
  const entries = new Map<string, CliItem>();
  let time = 0;
  let omitted = false;
  let previousUserTurn: string | undefined;
  function save(key: string, item: ItemContent, images?: Picture[]) {
    entries.set(key, {
      ...item,
      time: entries.get(key)?.time ?? time,
      ...(images?.length && { [cliImages]: images }),
    });
    if (entries.size > 300) {
      omitted = true;
      entries.delete(entries.keys().next().value!);
    }
  }
  function append(text: string, chunk: string) {
    const combined = text + chunk;
    if (combined.length <= historyLimit) return combined;
    omitted = true;
    return clean.whole(combined).slice(-historyLimit);
  }
  return {
    append,
    clean,
    drop: () => {},
    log: () => {},
    at(value: unknown, scale = 1) {
      const ms =
        typeof value === "number"
          ? value * scale
          : typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/u.test(value)
            ? Date.parse(value)
            : 0;
      time = Number.isSafeInteger(ms) && ms > 0 && Number.isFinite(new Date(ms).getTime()) ? ms : 0;
    },
    user(value: unknown, { files = [], turnId }: { files?: unknown[]; turnId?: string } = {}) {
      const { text, images } = prompt(
        Array.isArray(value) ? value : [{ type: "text", text: value }, ...files],
      );
      if (!text.trim()) return;
      const item: ItemContent = { kind: "user", text };
      if (turnId && turnId === previousUserTurn) item.continuesTurn = true;
      previousUserTurn = turnId;
      save(randomUUID(), item, images);
    },
    report(event: AdapterEvent) {
      if (event.type === "text-appended") {
        const item = entries.get(event.key);
        if (item?.kind === "agent" || item?.kind === "thinking") {
          save(event.key, { ...item, text: append(item.text, event.text) });
        }
        return;
      }
      if (event.type !== "item-added" && event.type !== "item-changed") return;
      const { content } = event;
      if (
        content.kind === "agent" ||
        content.kind === "thinking" ||
        content.kind === "tool" ||
        content.kind === "subagent" ||
        content.kind === "compaction"
      ) {
        const item = itemContentSchema.safeParse(content).data;
        if (item) save(event.key, item);
      }
    },
    items(cut = false, newer: CliItem[] = [], more = false) {
      const result = newer.slice().reverse();
      let left = historyLimit - jsonBytes(result);
      const full = () => result.length >= 300 || left <= 1;
      history: for (const content of [...entries.values()].reverse()) {
        if (full()) {
          cut = true;
          break;
        }
        const body = closed(content, null);
        const images = content[cliImages];
        const metadata = { time: content.time, ...(images && { [cliImages]: images }) };
        if (
          (body.kind === "user" && body.text) ||
          body.kind === "agent" ||
          body.kind === "thinking"
        ) {
          const base = { ...clean.fit({ ...body, text: "" }, itemLimit), ...metadata };
          if (base.kind !== "user" && base.kind !== "agent" && base.kind !== "thinking") continue;
          const overhead = jsonBytes(base);
          let text = clean.whole(body.text);
          while (text) {
            const part = full()
              ? ""
              : keepEnd(
                  text,
                  Math.min(left - 1, body.kind === "user" ? historyLimit : itemLimit) - overhead,
                );
            if (!part) {
              cut = true;
              break history;
            }
            const item = { ...base, text: part };
            result.push(item);
            left -= jsonBytes(item) + 1;
            text = text.slice(0, text.length - part.length);
          }
          continue;
        }
        const item = { ...clean.fit(body, itemLimit), ...metadata };
        const size = jsonBytes(item) + 1;
        if (size > left) {
          cut = true;
          break;
        }
        result.push(item);
        left -= size;
      }
      if ((cut || omitted || (more && full())) && result.length) {
        const notice = {
          kind: "notice",
          time: 0,
          text: "Earlier messages were left out.",
        } as const;
        left -= jsonBytes(notice) + 1;
        while (result.length >= 300 || left < 0) {
          const oldest = result.pop()!;
          left += jsonBytes(oldest) + 1;
          if (
            result.length < 299 &&
            (oldest.kind === "user" || oldest.kind === "agent" || oldest.kind === "thinking")
          ) {
            const text = keepEnd(oldest.text, left - jsonBytes({ ...oldest, text: "" }) - 1);
            if (text) result.push({ ...oldest, text });
          }
        }
        result.push(notice);
      }
      return result.reverse();
    },
  };
}

type Choice = {
  adapter: AgentAdapter;
  reference: string;
  folder: string;
  path: string;
  scope: string;
};
export function cliConversations(
  db: DatabaseSync,
  adapters: readonly AgentAdapter[],
  models: AgentModels,
  stores: (
    agent: string,
    base: CliOptions["env"],
  ) => { locations: Map<string, CliOptions["env"]>; forFolder: (path: string) => string },
  checkFolder: (folder: string) => Promise<string>,
  check: (adapter: AgentAdapter, choice?: Choice) => Promise<CliOptions>,
  ownName: (agent: string) => string | undefined,
) {
  const nameOf = ({ id, name }: AgentAdapter) => ownName(id) ?? name;
  const command = (adapter: AgentAdapter) => adapter.cliCommand ?? adapter.id;
  const choices = new Map<string, Choice>();
  const owned = db.prepare(
    `SELECT agent,agent_reference FROM sessions WHERE agent_reference IS NOT NULL
     UNION SELECT agent,agent_reference FROM removed_sessions WHERE agent_reference IS NOT NULL
     UNION SELECT agent,agent_reference FROM side_chat_copies`,
  );
  const find = db.prepare("SELECT id FROM sessions WHERE agent=? AND agent_reference=?");
  function existing({ adapter, reference }: Choice) {
    const id = find.get(adapter.id, reference)?.id;
    return typeof id === "string" ? id : undefined;
  }
  async function availability(adapter: AgentAdapter, options: CliOptions) {
    return adapter.check(
      {
        ...options,
        signal: AbortSignal.any([options.signal, AbortSignal.timeout(checkMs)]),
      },
      (listed) => {
        options.checkedModels = listed;
      },
    );
  }
  async function list(): Promise<Result<"sessions.cli">> {
    const problems = new Map<AgentAdapter, "signed-out" | "unreadable">();
    const groups = await Promise.all(
      adapters
        .filter((a) => a.cli !== undefined)
        .map(async (adapter) => {
          const results = [];
          function onReadError() {
            if (!problems.has(adapter)) problems.set(adapter, "unreadable");
          }
          const options = await check(adapter).catch((error: unknown) => {
            if (!(error instanceof MethodError && error.code === errorCode.agentUnavailable))
              onReadError();
          });
          if (!options) return [];
          const { locations, forFolder } = stores(adapter.id, options.env);
          for (const [scope, env] of locations) {
            const location = { ...options, env };
            const status = await availability(adapter, location).catch(() => undefined);
            if (status?.state !== "ready") {
              if (status?.state === "signed-out") problems.set(adapter, "signed-out");
              else if (status?.state !== "missing") onReadError();
              continue;
            }
            const rows = await adapter.cli!({ ...location, onReadError }).catch(() => {
              onReadError();
              return [];
            });
            for (const row of rows)
              results.push({ adapter, row, clean: options.clean, scope, forFolder });
          }
          return results;
        }),
    );
    const notices = Array.from(problems, ([adapter, reason]) => ({
      name: nameOf(adapter),
      reason,
    }));
    const programs = await cliProcesses(
      groups.flatMap((group) => {
        const unchecked = group.find(({ row }) => row.active === undefined);
        return unchecked ? [command(unchecked.adapter)] : [];
      }),
    );
    const seen = new Set(owned.all().map((r) => JSON.stringify([r.agent, r.agent_reference])));
    const conversations: Result<"sessions.cli">["conversations"] = [];
    let missing = false;
    let remaining = maxFrameLength - 1024 - jsonBytes(notices);
    const folders = new Map<string, Promise<string | undefined>>();
    const rows = groups.flat().sort((a, b) => b.row.updated - a.row.updated);
    for (let start = 0; start < rows.length; start += 32) {
      const batch = await Promise.all(
        rows.slice(start, start + 32).map(async ({ adapter, row, clean, scope, forFolder }) => {
          const { folder, reference, updated } = row;
          const key = JSON.stringify([adapter.id, reference]);
          if (
            seen.has(key) ||
            !reference ||
            reference.length > 1024 ||
            !Number.isSafeInteger(updated) ||
            updated < 0 ||
            !realPathSchema.safeParse(folder).success ||
            !isAbsolute(folder) ||
            holdsControlCharacter(folder) ||
            clean.whole(folder) !== folder
          )
            return;
          const title = sessionTitleSchema.safeParse(clean.line(row.title, maxTitleLength)).data;
          if (!title) return;
          const checked =
            folders.get(folder) ??
            checkFolder(folder).catch((error: unknown) => {
              if (error instanceof MethodError && error.code === errorCode.notFound) missing = true;
              return undefined;
            });
          folders.set(folder, checked);
          const path = await checked;
          if (!path || clean.whole(path) !== path || seen.has(key)) return;
          if (scope !== forFolder(path)) return;
          seen.add(key);
          const id = randomUUID();
          choices.set(id, { adapter, reference, folder, path, scope });
          return {
            id,
            key: createHash("sha256")
              .update(JSON.stringify([key, scope, folder, path]))
              .digest("base64url"),
            agent: adapter.id,
            name: nameOf(adapter),
            folder: path,
            title,
            updated,
            active: active(row, command(adapter), path, programs),
          };
        }),
      );
      for (const row of batch)
        if (row) {
          remaining -= jsonBytes(row) + 1;
          if (remaining < 0) break;
          conversations.push(row);
        }
      if (remaining < 0) break;
    }
    while (choices.size > Math.max(20000, conversations.length))
      choices.delete(choices.keys().next().value!);
    return {
      conversations,
      missing,
      problems: notices,
    };
  }
  async function take(
    id: string,
    confirmed: boolean,
    start: (
      row: CliConversation,
      agent: string,
      existing: () => string | undefined,
    ) => Promise<string>,
  ) {
    const choice = choices.get(id);
    const gone = new MethodError(errorCode.notFound, "This conversation is no longer available.");
    if (!choice || !adapters.includes(choice.adapter)) throw gone;
    const { adapter, reference, folder } = choice;
    const current = () => existing(choice);
    const session = current();
    if (session) return { session };
    const options = await check(adapter, choice);
    const status = await availability(adapter, options).catch(() => undefined);
    if (!status) throw gone;
    if (status.state !== "ready") throw new MethodError(errorCode.agentUnavailable, status.message);
    const name = command(adapter);
    const programs = confirmed ? undefined : await cliProcesses([name]);
    const beforeLoad = (row: CliConversation) => {
      if (!confirmed && active(row, name, choice.path, programs))
        throw new MethodError(
          errorCode.conflict,
          "This conversation may still be open in a terminal.",
        );
    };
    const rows = await adapter.cli!({ ...options, beforeLoad }, reference).catch(
      (error: unknown) => {
        if (error instanceof MethodError) throw error;
        return [];
      },
    );
    const row = rows.find((r) => r.reference === reference && r.folder === folder);
    if (!row?.items?.length) throw gone;
    const title = sessionTitleSchema.safeParse(options.clean.line(row.title, maxTitleLength)).data;
    if (!title || !Number.isSafeInteger(row.updated) || row.updated < 0) throw gone;
    beforeLoad(row);
    if (!row.model) row.thinkingLevel = undefined;
    const saved = row.model;
    if (row.model && row.offered === undefined) {
      const offered = await models
        .forConversation(adapter, options, row.model)
        .catch(() => undefined);
      row.model = offered?.id;
      if (!offered?.thinkingLevels.some(({ id }) => id === row.thinkingLevel))
        row.thinkingLevel = undefined;
    }
    if (row.offered === false || (saved && !row.model))
      row.items.push({
        kind: "notice",
        time: 0,
        text: "The previous model is unavailable. Using the default.",
      });
    row.title = title;
    row.folder = choice.path;
    return { session: await start(row, adapter.id, current) };
  }
  let pending: ReturnType<typeof list> | undefined;
  return {
    list: () =>
      (pending ??= list().finally(() => {
        pending = undefined;
      })),
    take,
  };
}
