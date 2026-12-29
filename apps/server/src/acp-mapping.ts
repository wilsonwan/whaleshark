import { createHash } from "node:crypto";
import type { StopReason, ToolCallStatus } from "@agentclientprotocol/sdk";
import {
  maxNoticeLength,
  maxToolNameLength,
  type ApprovalSubject,
  type FileChange,
  type ItemContent,
  type Tool,
} from "@whaleshark/protocol";
import { AcpUsage } from "./acp-usage.ts";
import type { AdapterEvent, AdapterOpenOptions, ReportedTurnEnd } from "./adapter.ts";
import { AcpCompactions } from "./acp-compactions.ts";
import { readId } from "./acp-answers.ts";
import { fileChange, ownString } from "./acp-diff.ts";
import type { AcpHooks, AcpToolCall } from "./acp-hooks.ts";
import { conversationHeld } from "./failure-words.ts";
import { acpTexts, markedText } from "./acp-texts.ts";
import {
  blockText,
  isObject,
  readNotice,
  readToolCall,
  type Fields,
  type ToolCallFields,
} from "./acp-updates.ts";
import { fitsText, type TextCleaner } from "./clean-text.ts";
import { jsonBytes, maxContentBytes } from "./item-size.ts";
import { acpPlan } from "./plan.ts";

export interface AcpMappingSink {
  folder?: string;
  replayingHistory?: boolean;
  clean: TextCleaner;
  report(event: AdapterEvent): void;
  /** The reason holds none of the agent's text. */
  drop(reason: string): void;
  /** The line holds none of the agent's text. */
  log(line: string): void;
}

export const maxTextUnitsPerItem = 512 * 1024;

export const maxToolCalls = 1000;

export const maxFinishedToolCalls = 2048;

export const maxChangesPerToolCall = 100;

const maxUnitsOfOpenCalls = 16 * 1024 * 1024;

const minUnitsPerCall = 16 * 1024;

const maxIdLength = 256;

export function toolId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maxIdLength;
}

type Group = "agent" | "thinking";

interface OpenText {
  key: string;
  group: Group;
  messageId: string | null;
  text: string;
}

interface StoredCall {
  paths: string[];
  call: AcpToolCall;
  meta: Fields;
  shown?: Tool;
  denied?: boolean;
  obscured?: boolean;
  textCut: boolean;
  outputCut: boolean;
  emptyEdits?: number[];
  changesOmitted: number;
  changesBytes: number;
  size: number;
}

type OpenCall = StoredCall & {
  reviewed: boolean;
  version: number;
  timelineId?: string;
  trustOnly: boolean;
};

const callKey = (id: string, childSession?: string) => JSON.stringify([childSession, id]);

interface ParsedContent {
  text: string | null;
  textCut: boolean;
  emptyEdits?: number[];
  changes: FileChange[];
  changesBytes: number;
  omitted: number;
}

const silentTypes = new Set([
  "plan_update",
  "plan_removed",
  "available_commands_update",
  "current_mode_update",
  "config_option_update",
  "session_info_update",
  "cursor_update",
  "token_usage",
  "usage_update",
  "compaction_update",
  "compaction_summary_chunk",
  "subagent_update",
  "session_message",
  "session_message_chunk",
  "user_message_chunk",
]);

const detailedKinds = new Set<string | null>(["edit", "delete", "move", "read", "fetch"]);

type MappingHooks = Pick<AcpHooks, "name" | "tool" | "mcpTool" | "commandField" | "programSays">;

export class AcpMapping {
  readonly #hooks: MappingHooks;
  readonly #sink: AcpMappingSink;
  #session: string | undefined;
  #turn = 0;
  #model: string | null = null;
  #modelId?: string;
  #manual = false;
  #compactions: AcpCompactions;
  #usage?: AcpUsage;

  promptUsage(result: unknown) {
    this.#usage?.prompt(result);
  }

  startUsage(
    session: string,
    open: AdapterOpenOptions,
    promptUsage?: AcpHooks["promptUsage"],
    reportsCost?: boolean,
  ) {
    this.#usage ??= new AcpUsage(session, open, promptUsage, reportsCost);
    this.#usage.start(this.#modelId);
  }

  model(id?: string, name?: string) {
    const next = name ?? id ?? null;
    if (id !== this.#modelId || next !== this.#model) this.#finishText();
    if (id !== this.#modelId) this.#usage?.change(id);
    this.#modelId = id;
    this.#model = next;
  }

  conversation(update: Fields, context: boolean, active = this.#running) {
    if (update.sessionUpdate === "compaction_update" && active)
      this.#compactions.update(update, this.#turn, this.#manual, maxToolCalls, () =>
        this.#finishText(),
      );
    else if (update.sessionUpdate === "token_usage" || update.sessionUpdate === "usage_update") {
      this.#usage?.update(update, active);
      if (active && update.sessionUpdate === "usage_update")
        this.#compactions.usage(update, context);
    }
  }
  #running = false;
  #late = 0;
  #open: OpenText | null = null;
  #texts = 0;
  #notices = 0;
  readonly #clean: TextCleaner;
  #tools = new Map<string, OpenCall>();
  #revision = 0;
  #finished = new Set<string>();
  #past = new Set<string>();
  #completeHistory = true;
  #kept = 0;
  #capLogged = false;

  constructor(hooks: MappingHooks, sink: AcpMappingSink) {
    this.#hooks = hooks;
    this.#sink = sink;
    this.#clean = sink.clean;
    this.#compactions = new AcpCompactions(sink);
  }

  /** Updates of any other session are ignored. */
  setSession(sessionId: string): void {
    this.#session = sessionId;
  }

  beginTurn(manual = false): void {
    this.#manual = manual;
    this.#logLate();
    this.#turn++;
    this.#forgetTurn();
    this.#running = true;
  }

  #readCall(update: Fields) {
    const fields = readToolCall(update);
    if (fields && this.#hooks.mcpTool) {
      for (const key of ["_meta", "locations"]) {
        if (update[key] !== undefined) {
          const digest = createHash("sha256").update(JSON.stringify(update[key])).digest("hex");
          fields.meta = { ...fields.meta, [key]: digest };
        }
      }
    }
    return fields;
  }

  permission(update: Fields, child: boolean, sessionId?: unknown) {
    const fields = this.#readCall(update);
    if (!fields || !toolId(fields.id)) return;
    const childSession = child ? readId(sessionId) : undefined;
    if (child && !childSession) return;
    const key = callKey(fields.id, childSession);
    const existing = this.#tools.get(key);
    if (this.#finished.has(key) || (!existing && this.#past.has(key))) return;
    const stored = merge(existing, fields, this.#parseContent(fields, existing), this.#clean);
    const { call } = stored;
    if (call.status === "failed" || call.status === "completed") return;
    const tool = this.#toolOf(stored);
    return {
      call,
      unchanged:
        this.#completeHistory &&
        !this.#past.has(key) &&
        (!existing || (!existing.reviewed && sameAction(existing, stored, fields))),
      meta: stored.meta,
      subject: stored.obscured
        ? undefined
        : approvalSubject(stored, tool, this.#clean, this.#sink.folder, this.#hooks.commandField),
    };
  }

  notePermission(id: string, update: Fields, childSession?: string, trust = false) {
    this.#toolCall(update, childSession, trust ? "trust" : "tool");
    return this.#tools.get(callKey(id, childSession))?.version;
  }

  current(id: string, version: number | undefined, childSession?: string) {
    return version !== undefined && this.#tools.get(callKey(id, childSession))?.version === version;
  }

  deny(id: string): void {
    const stored = this.#tools.get(callKey(id));
    if (stored) stored.denied = true;
  }

  /** Maps the params of one `session/update`. Never throws. */
  update(params: unknown, child = false): void {
    try {
      this.#update(params, child);
    } catch {
      this.#sink.drop("an update that could not be mapped");
    }
  }

  notice(text: string): void {
    if (!this.#running) return;
    try {
      this.#addNotice(text);
    } catch {
      this.#sink.drop("a notice that could not be added");
    }
  }

  /**
   * Does nothing when no turn runs. Adds the tool calls that still waited for their details. The
   * server finishes the turn's items itself, so no item's end is reported.
   */
  endTurn(end: ReportedTurnEnd): void {
    if (!this.#running) return;
    this.#usage?.flush();
    this.#compactions.flush();
    this.#addWaiting();
    this.#running = false;
    for (const id of this.#finished) this.#remember(this.#past, id);
    for (const [id, stored] of this.#tools) {
      if (!stored.trustOnly) this.#remember(this.#past, id);
    }
    this.#forgetTurn();
    this.#sink.report({
      type: "turn-ended",
      ...end,
      ...(this.#usage?.acceptsCalls && { usagePending: true }),
    });
  }

  /** Adds the tool calls that still waited for their details. Call it before the exit is reported. */
  close(): void {
    this.#usage?.flush();
    this.#compactions.flush();
    this.#addWaiting();
    this.#logLate();
  }

  #logLate(): void {
    if (this.#late === 0) return;
    const count = this.#late;
    this.#late = 0;
    this.#sink.log(`${count} updates came after the turn ended and were dropped`);
  }

  #remember(ids: Set<string>, id: string) {
    if (!ids.has(id) && ids.size >= maxFinishedToolCalls) {
      this.#completeHistory = false;
      const [oldest] = ids;
      if (oldest !== undefined) ids.delete(oldest);
    }
    ids.add(id);
  }

  #forgetTurn(): void {
    this.#open = null;
    this.#texts = 0;
    this.#notices = 0;
    this.#tools.clear();
    this.#compactions.clear();
    this.#finished.clear();
    this.#kept = 0;
    this.#capLogged = false;
  }

  #update(params: unknown, child: boolean): void {
    if (!isObject(params)) return this.#sink.drop("a session update that is not an object");
    const { sessionId, update } = params;
    if (typeof sessionId !== "string") return this.#sink.drop("a session update without a session");
    if (sessionId !== this.#session) {
      if (
        child &&
        this.#running &&
        readId(sessionId) &&
        isObject(update) &&
        (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update")
      )
        this.#toolCall(update, sessionId);
      return;
    }
    if (isObject(update) && update.sessionUpdate === "prompt_suggestions_update")
      return this.#suggestions(update);
    if (!this.#running) {
      this.#late++;
      return;
    }
    if (!isObject(update)) return this.#sink.drop("a session update without an update");
    const type = update.sessionUpdate;
    switch (type) {
      case "agent_message_chunk":
        return this.#chunk("agent", update);
      case "agent_thought_chunk":
        return this.#chunk("thinking", update);
      case "tool_call":
      case "tool_call_update":
        return this.#toolCall(update);
      case "notice":
        return this.#noticeUpdate(update);
      case "plan": {
        const plan = acpPlan(update);
        return plan ? this.#sink.report(plan) : this.#sink.drop("a plan that cannot be read");
      }
      default:
        if (typeof type === "string" && silentTypes.has(type)) return;
        return this.#sink.drop("an update of an unknown type");
    }
  }

  #suggestions(update: Fields): void {
    const { suggestions } = update;
    if (!Array.isArray(suggestions))
      return this.#sink.drop("prompt suggestions that are not a list");
    const text = suggestions.map(textOnlyPrompt).find((prompt) => prompt !== undefined) ?? "";
    this.#sink.report({ type: "prompt-suggestion", text });
  }

  #chunk(group: Group, update: Fields): void {
    const { content, messageId } = update;
    if (!isObject(content)) return this.#sink.drop("a chunk without content");
    const text = blockText(content);
    if (text === undefined) return this.#sink.drop("a content block that could not be read");
    const said = group === "agent" ? this.#hooks.programSays?.(text) : undefined;
    if (said === "aside") return;
    if (said === "no-answer") return this.#addNotice(acpTexts.noAnswer(this.#hooks.name), true);
    const id = typeof messageId === "string" ? wholeId(messageId) : null;
    if (this.#open && (this.#open.group !== group || this.#open.messageId !== id)) {
      if (text !== "") this.#finishText();
    }
    for (let rest = text; rest !== "";) {
      let room = maxTextUnitsPerItem - (this.#open?.text.length ?? 0);
      if (rest.length > room && isHighSurrogate(rest.charCodeAt(room - 1))) room--;
      if (room <= 0) {
        rest = this.#splitText() + rest;
        continue;
      }
      const part = rest.slice(0, room);
      this.#addText(group, id, part === text ? part : ownString(part));
      rest = rest.slice(room);
    }
  }

  /** Finishes a full item. A secret that may have begun at its end moves to the next item whole. */
  #splitText(): string {
    const open = this.#open;
    const held = open ? this.#clean.heldTail(open.text) : 0;
    const moved = open && held > 0 && held < open.text.length ? open.text.slice(-held) : "";
    if (open && moved) open.text = open.text.slice(0, -moved.length);
    this.#finishText();
    return moved;
  }

  #addText(group: Group, messageId: string | null, text: string): void {
    if (this.#open) {
      this.#open.text += text;
      return this.#sink.report({ type: "text-appended", key: this.#open.key, text });
    }
    const key = `${this.#turn}/text/${this.#texts++}`;
    this.#open = { key, group, messageId, text };
    this.#sink.report({ type: "item-added", key, content: this.#textContent(group, text, true) });
  }

  #textContent(group: Group, text: string, streaming: boolean) {
    return group === "agent"
      ? { kind: "agent", author: this.#hooks.name, model: this.#model, text, streaming }
      : { kind: "thinking", text, streaming };
  }

  #finishText(): void {
    const open = this.#open;
    this.#open = null;
    if (open === null) return;
    this.#sink.report({
      type: "item-changed",
      key: open.key,
      content: this.#textContent(open.group, open.text, false),
    });
  }

  #noticeUpdate(update: Fields): void {
    const text = readNotice(update);
    if (text === undefined) {
      return this.#sink.drop("a notice that does not match its schema");
    }
    this.#addNotice(text);
  }

  #addNotice(text: string, noAnswer = false): void {
    const cut = this.#clean.cut(text, maxNoticeLength);
    if (cut === "") return this.#sink.drop("a notice without text");
    this.#finishText();
    this.#sink.report({
      type: "item-added",
      key: `${this.#turn}/notice/${this.#notices++}`,
      content: { kind: "notice", text: cut },
      ...(noAnswer && { noAnswer }),
    });
  }

  #toolCall(update: Fields, childSession?: string, permission?: "trust" | "tool"): void {
    const fields = this.#readCall(update);
    if (fields === undefined) {
      return this.#sink.drop("a tool call that does not match its schema");
    }
    const { id } = fields;
    if (!toolId(id)) {
      return this.#sink.drop("a tool call without a usable id");
    }
    const key = callKey(id, childSession);
    if (this.#finished.has(key)) return;
    const existing = this.#tools.get(key);
    const changesPast = update.sessionUpdate === "tool_call_update" && this.#past.has(key);
    if (existing === undefined && changesPast) {
      this.#late++;
      return;
    }
    if (existing === undefined && this.#tools.size >= maxToolCalls) {
      if (!this.#capLogged) {
        this.#capLogged = true;
        this.#sink.log(
          `a turn has more than ${maxToolCalls} tool calls at once, and the rest are dropped`,
        );
      }
      return;
    }
    const others = this.#kept - (existing?.size ?? 0);
    const room = this.#roomBeside(others);
    const merged = cutCall(
      merge(existing, fields, this.#parseContent(fields, existing), this.#clean),
      room,
      this.#clean,
    );
    const same = existing && sameAction(existing, merged, fields);
    const trustOnly = permission === "trust" && (!existing || existing.trustOnly);
    if (permission && same && existing.trustOnly === trustOnly) {
      existing.reviewed = true;
      return;
    }
    const stored: OpenCall = {
      ...merged,
      reviewed: !!permission || (!!existing && (existing.reviewed || !same)),
      version: same ? existing.version : ++this.#revision,
      timelineId: childSession === undefined && !trustOnly ? ownString(id) : undefined,
      trustOnly,
    };
    this.#tools.set(key, stored);
    if (!existing && stored.timelineId) this.#finishText();
    const ended = stored.call.status === "completed" || stored.call.status === "failed";
    if (stored.timelineId) {
      const tool = this.#toolOf(stored);
      const waiting =
        stored.shown === undefined &&
        !ended &&
        tool.kind === "other" &&
        detailedKinds.has(stored.call.kind);
      if (!waiting || this.#sink.replayingHistory) this.#showTool(id, stored, tool, room);
    }
    this.#kept = others + stored.size;
    if (ended) {
      this.#tools.delete(key);
      this.#kept = others;
      this.#remember(this.#finished, key);
    }
  }

  #roomBeside(others: number): number {
    return Math.max(minUnitsPerCall, maxUnitsOfOpenCalls - others) / 2;
  }

  #showTool(id: string, stored: StoredCall, mapped: Tool, room: number, final = false): void {
    const { shown } = stored;
    let tool = mapped;
    if (shown && shown.kind !== "other" && shown.kind !== mapped.kind) tool = shown;
    const content = toolContent(tool, stored.call.status, (content) =>
      this.#clean.fit(content, Math.min(room, maxContentBytes)),
    );
    if (stored.denied && (content.status === "failed" || final)) content.status = "declined";
    stored.shown = content.tool;
    stored.size += jsonBytes(content);
    if (shown === undefined) this.#finishText();
    this.#sink.report({
      type: shown === undefined ? "item-added" : "item-changed",
      key: `${this.#turn}/tool/${id}`,
      content,
    });
  }

  #addWaiting(): void {
    if (!this.#running) return;
    for (const stored of this.#tools.values()) {
      if (stored.timelineId && (stored.shown === undefined || stored.denied)) {
        this.#showTool(
          stored.timelineId,
          stored,
          this.#toolOf(stored),
          this.#roomBeside(this.#kept),
          true,
        );
      }
    }
  }

  #toolOf(stored: StoredCall): Tool {
    const tool = genericTool(stored);
    try {
      return this.#hooks.tool?.(stored.call, tool) ?? tool;
    } catch {
      this.#sink.drop("a tool hook that failed");
      return tool;
    }
  }

  #parseContent(
    fields: ToolCallFields,
    existing: StoredCall | undefined,
  ): ParsedContent | undefined {
    const { content } = fields;
    if (content === undefined) return undefined;
    const kind = existing?.call.kind ?? fields.kind ?? null;
    const parts: string[] = [];
    const changes: FileChange[] = [];
    const emptyEdits: number[] = [];
    let omitted = 0;
    let unreadable = false;
    for (const part of content) {
      const type = isObject(part) ? part.type : undefined;
      if (type === "terminal" || type === "session") continue;
      if (isObject(part) && type === "content" && isObject(part.content)) {
        const text = blockText(part.content);
        if (text === undefined) unreadable = true;
        else parts.push(text);
      } else if (
        isObject(part) &&
        type === "diff" &&
        typeof part.path === "string" &&
        typeof part.newText === "string" &&
        (part.oldText === undefined || part.oldText === null || typeof part.oldText === "string")
      ) {
        if (changes.length < maxChangesPerToolCall) {
          if (kind === null && part.oldText != null && part.newText === "")
            emptyEdits.push(changes.length);
          changes.push(
            fileChange(part.path, part.oldText, part.newText, kind, (line) => this.#sink.log(line)),
          );
        } else {
          omitted++;
        }
      } else {
        unreadable = true;
      }
    }
    if (unreadable) this.#sink.drop("tool call content that could not be read");
    const fitted = { ...fitChanges(changes, omitted, maxContentBytes, this.#clean), emptyEdits };
    if (parts.length === 0) return { text: null, textCut: false, ...fitted };
    const joined = parts.join("\n");
    const kept = this.#clean.keepEnd(joined);
    return { text: ownString(kept.text), textCut: kept.cut, ...fitted };
  }
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;

const shortTextParts = 32;
const longTextParts = 8;

function wholeId(id: string): string {
  if (id.length <= maxIdLength) return ownString(id);
  return `\0sha256 ${createHash("sha256").update(id, "utf16le").digest("hex")}`;
}

function fitChanges(changes: FileChange[], omitted: number, budget: number, clean: TextCleaner) {
  if (changes.length === 0) return { changes, omitted, changesBytes: 0 };
  const tool: Tool = { kind: "edit", changes, changesOmitted: omitted };
  const fitted = toolContent(tool, "pending", (content) => clean.keepContent(content, budget))
    .tool as typeof tool;
  return {
    changes: fitted.changes,
    omitted: fitted.changesOmitted,
    changesBytes: jsonBytes(fitted.changes),
  };
}

const unitsOf = ({ call, paths, changesBytes }: StoredCall): number =>
  paths.reduce((sum, path) => sum + path.length + 1, 0) +
  changesBytes +
  [
    call.title,
    call.name,
    call.kind,
    call.text,
    call.output.json,
    ...Object.values(call.input),
  ].reduce((sum, text) => sum + (text?.length ?? 0), 0);

function cutCall(stored: StoredCall, units: number, clean: TextCleaner): StoredCall {
  const size = unitsOf(stored);
  if (size <= units) return { ...stored, size };
  const { call } = stored;
  const short = <T extends string | null>(text: T) =>
    (text === null ? null : ownString(clean.keep(text, Math.floor(units / shortTextParts)))) as T;
  const end = (text: string | null) => {
    if (text === null) return { text, cut: false };
    const kept = clean.keepEnd(text, Math.floor(units / longTextParts));
    return { text: ownString(kept.text), cut: kept.cut };
  };
  const text = end(call.text);
  const json = end(call.output.json);
  const { changes, omitted, changesBytes } = fitChanges(
    [...call.changes],
    stored.changesOmitted,
    Math.floor(units / longTextParts),
    clean,
  );
  const { input } = call;
  const path = short(call.path);
  const cut: StoredCall = {
    ...stored,
    obscured: true,
    paths: path === null ? [] : [path],
    call: {
      ...call,
      title: short(call.title),
      name: short(call.name),
      path,
      input: {
        json: short(input.json),
        command: short(input.command),
        query: short(input.query),
        url: short(input.url),
      },
      output: { ...call.output, json: json.text },
      text: text.text,
      changes,
    },
    textCut: stored.textCut || text.cut,
    outputCut: stored.outputCut || json.cut,
    changesOmitted: omitted,
    changesBytes,
  };
  return { ...cut, size: unitsOf(cut) };
}

function parseInput(raw: unknown, own: (text: string) => string) {
  const fields = isObject(raw) ? raw : {};
  const command = fields.command;
  const joined =
    typeof command === "string"
      ? command
      : Array.isArray(command) && command.every((part) => typeof part === "string")
        ? command.join(" ")
        : null;
  const query = typeof fields.query === "string" ? fields.query : fields.pattern;
  const source = raw === null ? null : JSON.stringify(raw);
  const json = source === null ? null : own(source);
  return {
    cut: json !== source,
    input: {
      json,
      command: joined === null ? null : own(joined),
      query: typeof query === "string" ? own(query) : null,
      url: typeof fields.url === "string" ? own(fields.url) : null,
    },
  };
}

function parseOutput(
  raw: unknown,
  clean: TextCleaner,
): { output: AcpToolCall["output"]; cut: boolean } {
  const fields = isObject(raw) ? raw : {};
  const code = fields.exitCode ?? fields.exit_code;
  const exitCode = Number.isSafeInteger(code) ? (code as number) : null;
  const text = raw === null ? undefined : JSON.stringify(raw);
  if (text === undefined) return { output: { json: null, exitCode }, cut: false };
  const kept = clean.keepEnd(text);
  return { output: { json: ownString(kept.text), exitCode }, cut: kept.cut };
}

function sameAction(before: StoredCall, after: StoredCall, fields: ToolCallFields): boolean {
  const a = before.call;
  const b = after.call;
  return (
    !after.obscured &&
    (a.kind === null || a.kind === (fields.kind ?? b.kind)) &&
    a.name === b.name &&
    a.title === b.title &&
    a.input.json === b.input.json &&
    before.paths.length === after.paths.length &&
    before.paths.every((path, index) => path === after.paths[index]) &&
    a.changes === b.changes &&
    JSON.stringify(before.meta) === JSON.stringify(after.meta)
  );
}

function merge(
  existing: StoredCall | undefined,
  fields: ToolCallFields,
  content: ParsedContent | undefined,
  clean: TextCleaner,
): StoredCall {
  const own = (text: string) => ownString(clean.keep(text));
  const before = existing?.call;
  const paths = fields.paths?.map(own) ?? existing?.paths ?? [];
  const input = fields.rawInput === undefined ? undefined : parseInput(fields.rawInput, own);
  const output = fields.rawOutput === undefined ? undefined : parseOutput(fields.rawOutput, clean);
  const text = (value: string | undefined) => (value === undefined ? undefined : own(value));
  return {
    paths,
    meta: { ...existing?.meta, ...fields.meta },
    call: {
      title: text(fields.title) ?? before?.title ?? "",
      name: text(fields.name) ?? before?.name ?? null,
      kind: before?.kind ?? fields.kind ?? null,
      status: fields.status ?? before?.status ?? "pending",
      input: input?.input ?? before?.input ?? { json: null, command: null, query: null, url: null },
      output: output?.output ?? before?.output ?? { json: null, exitCode: null },
      text: content ? content.text : (before?.text ?? null),
      changes: content?.changes ?? before?.changes ?? [],
      path: paths[0] ?? null,
    },
    shown: existing?.shown,
    denied: existing?.denied,
    obscured:
      existing?.obscured ||
      input?.cut ||
      (fields.title !== undefined && !fitsText(fields.title)) ||
      fields.paths?.some((path) => !fitsText(path)) ||
      fields.content?.some(
        (part) =>
          isObject(part) &&
          part.type === "diff" &&
          (typeof part.path !== "string" || !fitsText(part.path)),
      ),
    textCut: content?.textCut ?? existing?.textCut ?? false,
    outputCut: output?.cut ?? existing?.outputCut ?? false,
    emptyEdits: content?.emptyEdits ?? existing?.emptyEdits,
    changesOmitted: content?.omitted ?? existing?.changesOmitted ?? 0,
    changesBytes: content?.changesBytes ?? existing?.changesBytes ?? 0,
    size: 0,
  };
}

type ToolContent = Extract<ItemContent, { kind: "tool" }>;

function toolContent(
  tool: Tool,
  status: ToolCallStatus,
  fit: (content: ToolContent) => ItemContent,
) {
  const content: ToolContent = {
    kind: "tool",
    tool,
    status: status === "completed" ? "done" : status === "failed" ? "failed" : "running",
    duration: null,
  };
  return fit(content) as ToolContent;
}

export function quotedArgument(value: string) {
  return /^[a-zA-Z0-9_./:@%+=,-]+$/u.test(value)
    ? value
    : "'" + value.replaceAll("'", "'\\''") + "'";
}

function approvalSubject(
  { call, paths }: StoredCall,
  tool: Tool,
  clean: TextCleaner,
  folder: string | undefined,
  commandField?: string,
): ApprovalSubject | undefined {
  const raw: unknown = call.input.json === null ? null : JSON.parse(call.input.json);
  const fields = isObject(raw) ? raw : {};
  const argument = (value: string) => quotedArgument(clean.whole(value));
  if (tool.kind === "command") {
    if (!tool.command.trim()) return;
    if (!call.input.command) {
      if (
        commandField
          ? fields[commandField] !== tool.command
          : call.input.json && tool.command === call.title
      )
        return;
    }
    let command = clean.whole(tool.command);
    if (Array.isArray(fields.command)) {
      if (!fields.command.every((part) => typeof part === "string")) return;
      command = fields.command.map(argument).join(" ");
    }
    if (fields.args !== undefined) {
      if (!Array.isArray(fields.args) || !fields.args.every((arg) => typeof arg === "string"))
        return;
      command = [command, ...fields.args.map(argument)].join(" ");
    }
    command = markedText(clean.whole(command));
    if (!fitsText(command)) return;
    return { kind: "command", command };
  }
  if (tool.kind === "edit") {
    if (tool.changesOmitted) return;
    const resolved = (path: string) => {
      if (!folder) return path;
      const absolute = path.startsWith("/") ? path : `${folder}/${path}`;
      return absolute
        .split("/")
        .filter((part) => part !== "" && part !== ".")
        .join("/");
    };
    const targets = new Set(tool.changes.map((change) => resolved(change.path)));
    for (const path of [fields.path, fields.Path, fields.filePath, fields.file_path, ...paths]) {
      if (path == null) continue;
      if (typeof path !== "string" || !path.trim()) return;
      if (!targets.has(resolved(path))) return;
    }
    const changes = tool.changes.map((change) => ({
      ...change,
      path: markedText(clean.whole(change.path)),
    }));
    if (changes.some(({ path }) => !path.trim() || !fitsText(path))) return;
    return { kind: "edit", changes, changesOmitted: 0 };
  }
  const name = markedText(clean.whole(call.name || call.title || call.kind || ""));
  if (!name?.trim() || (!call.title.trim() && !call.name?.trim() && !call.path && !call.input.json))
    return;
  const original = call.input.json ?? (call.path ? JSON.stringify({ path: call.path }) : null);
  const input = original === null ? null : markedText(clean.whole(original));
  if (input && !fitsText(input)) return;
  if (!input && !fitsText(name, maxToolNameLength)) return;
  return { kind: "tool", name: clean.cut(name, maxToolNameLength), input };
}

function genericTool(stored: StoredCall): Tool {
  const { call, textCut, changesOmitted } = stored;
  const output = { output: call.text, outputTruncated: textCut };
  switch (call.kind) {
    case "execute":
      return {
        kind: "command",
        command: call.input.command ?? call.title,
        ...output,
        exitCode: call.output.exitCode,
      };
    case "edit":
    case "delete":
    case "move":
      if (!call.changes.length) return otherTool(stored);
      return {
        kind: "edit",
        changes: call.changes.map((change, index) =>
          call.kind === "delete" && stored.emptyEdits?.includes(index)
            ? { ...change, change: "deleted" }
            : change,
        ),
        changesOmitted,
      };
    case "read":
      return call.path === null
        ? otherTool(stored)
        : { kind: "read", path: call.path, lines: null };
    case "search":
      return {
        kind: "search",
        query: call.input.query ?? call.title,
        path: call.path,
        results: null,
        ...output,
      };
    case "fetch":
      return call.input.url === null
        ? otherTool(stored)
        : { kind: "fetch", url: call.input.url, ...output };
    default:
      return otherTool(stored);
  }
}

function otherTool({ call, textCut, outputCut }: StoredCall): Tool {
  const named = call.name !== null && call.name !== "";
  return {
    kind: "other",
    name: named ? call.name! : call.title,
    summary: named && call.title !== "" ? call.title : null,
    input: call.input.json,
    output: call.text ?? call.output.json,
    outputTruncated: call.text === null ? outputCut : textCut,
  };
}

export function promptAnswerEnd(
  name: string,
  answer:
    | { stopReason: unknown }
    | { error: { code: number; message: string }; limit?: { resetsAt: number | null } },
  clean: TextCleaner,
  log: (line: string) => void,
): ReportedTurnEnd {
  if ("error" in answer) {
    const { code, message } = answer.error;
    const text = clean.cut(message, 2000);
    return {
      outcome: "failed",
      ...(answer.limit && { limit: answer.limit }),
      error:
        code === -32000 && !conversationHeld.test(message)
          ? acpTexts.signedOutTurn(name)
          : /\S/u.test(text)
            ? text
            : requestFailure(name, code),
    };
  }
  const reason = answer.stopReason as StopReason;
  switch (reason) {
    case "end_turn":
      return { outcome: "done" };
    case "cancelled":
      return { outcome: "interrupted" };
    case "max_tokens":
      return { outcome: "failed", error: acpTexts.maxTokens(name) };
    case "max_turn_requests":
      return { outcome: "failed", error: acpTexts.maxTurnRequests(name) };
    case "refusal":
      return { outcome: "failed", error: acpTexts.refusal(name) };
    default:
      log(
        `the agent stopped a turn for a reason it did not name: ${clean.quote(printable(reason), 64)}`,
      );
      return { outcome: "failed", error: acpTexts.unknownStopReason(name) };
  }
}

function requestFailure(name: string, code: number): string {
  if (code === -32800) return `${name} cancelled the request.`;
  if (code === -32003) return `${name} reached a usage limit.`;
  if (code === -32004) return `${name} is busy. Try again later.`;
  return acpTexts.noAnswer(name);
}

function printable(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || value === null)
    return String(value);
  return typeof value;
}

function textOnlyPrompt(suggestion: unknown): string | undefined {
  if (!isObject(suggestion) || !Array.isArray(suggestion.prompt) || !suggestion.prompt.length)
    return undefined;
  let text = "";
  for (const block of suggestion.prompt) {
    if (!isObject(block) || block.type !== "text" || typeof block.text !== "string")
      return undefined;
    text += block.text;
  }
  return text;
}
