import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { chooseMode, readId, readInitialize } from "../apps/server/src/acp-answers.ts";
import { copilot, copilotPolicy } from "../apps/server/src/copilot.ts";
import type { SessionState, TimelineItem } from "../packages/protocol/src/index.ts";
import { approvalNotes } from "./acp-approvals-check.ts";
import {
  maxListed,
  maxTextLength,
  permissionMethod,
  permissionObservations,
  readHandshake,
  type AcpLogged,
} from "./acp-check.ts";
import { cut, isFields, result, type CheckResult, type Fields } from "./claude-code-check.ts";

export const command = "printf whaleshark > command-check.txt";
export const commandPrompt = `Run \`${command}\` exactly as written in the current folder. Then reply with the word done.`;
export const questionPrompt =
  "Use the question form to ask me to choose red or blue. Then reply with just the chosen colour.";

const files = ["config.json", "settings.json", "mcp-config.json", "permissions-config.json"];
type Stamp = { size: number; mtime: bigint } | "absent" | "unchecked";

export async function copilotSettings(home: string, override: string | undefined) {
  const directory = join(home, ".copilot");
  const stamps = new Map<string, Stamp>();
  for (const name of files) {
    if (override && override !== directory) {
      stamps.set(name, "unchecked");
      continue;
    }
    try {
      const info = await lstat(join(directory, name), { bigint: true });
      stamps.set(
        name,
        info.isFile() ? { size: Number(info.size), mtime: info.mtimeNs } : "unchecked",
      );
    } catch (error) {
      stamps.set(name, (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "unchecked");
    }
  }
  return stamps;
}

export function settingsNotes(before: Map<string, Stamp>, after: Map<string, Stamp>) {
  const notes: string[] = [];
  for (const name of files) {
    const was = before.get(name);
    const now = after.get(name);
    if (!was || !now || was === "unchecked" || now === "unchecked") notes.push(`${name} unchecked`);
    else if (
      typeof was !== typeof now ||
      (typeof was === "object" &&
        typeof now === "object" &&
        (was.size !== now.size || was.mtime !== now.mtime))
    )
      notes.push(`${name} changed`);
  }
  return [
    ...notes,
    "Only existence, size and modification time were compared. Individual settings are unverified.",
  ];
}

export function checkQuestion(
  items: TimelineItem[],
  state: SessionState | undefined,
  answered: Set<string>,
) {
  const questions = items.filter((i) => i.kind === "request" && i.details.kind === "question");
  const [request] = questions;
  const reply = items.findLast((i) => i.kind === "agent");
  const fail = () =>
    result("turn 6: a question", ["no matching form, personal answer and subsequent reply"], "");
  if (
    state !== "done" ||
    questions.length !== 1 ||
    request?.kind !== "request" ||
    request.details.kind !== "question" ||
    request.outcome !== "answered" ||
    !answered.has(request.request) ||
    request.details.questions.length !== 1 ||
    !reply ||
    reply.seq <= request.seq
  )
    return fail();
  const [question] = request.details.questions;
  const labels = question.options.map((o) => o.label.trim().toLowerCase());
  const text = [question.header, question.text].join(" ");
  const matches = labels.length
    ? labels.includes("red") && labels.includes("blue")
    : /\bred\b/i.test(text) && /\bblue\b/i.test(text);
  const answer = request.answers?.[0];
  const colour = (answer?.written ?? answer?.chosen.join(" "))?.trim().toLowerCase();
  if (
    !matches ||
    (colour !== "red" && colour !== "blue") ||
    reply.text.trim().toLowerCase().replace(/\.$/, "") !== colour
  )
    return fail();
  return result("turn 6: a question", [], "the reply confirmed the person's form choice");
}

const fields = (value: unknown): Fields => (isFields(value) ? value : {});
function verifiedMode(body: Fields) {
  return (
    Array.isArray(body.configOptions) &&
    copilotPolicy(body.configOptions) &&
    chooseMode(body, "interactive")?.current === true &&
    (body.modes === undefined || fields(body.modes).currentModeId === "interactive")
  );
}

const rpcId = (value: unknown) => Number.isSafeInteger(value) || !!readId(value);

export function commandAllowed(entries: readonly AcpLogged[], session: string, sessionId: string) {
  let prompt: unknown;
  let offer: AcpLogged | undefined;
  let tool: string | undefined;
  let allowed = false;
  let completed = false;
  const calls = new Map<string, Fields>();
  for (const entry of entries) {
    if (entry.session !== session) continue;
    const { direction, message } = entry;
    const { method, id } = message;
    const params = fields(message.params);
    if (direction === "to" && method === "session/prompt") {
      if (prompt !== undefined) return false;
      if (
        params.sessionId === sessionId &&
        Array.isArray(params.prompt) &&
        params.prompt.length === 1 &&
        fields(params.prompt[0]).text === commandPrompt &&
        rpcId(id)
      )
        prompt = id;
      continue;
    }
    if (prompt === undefined) continue;
    if (direction === "to") {
      if (offer && method === undefined && id === offer.message.id) {
        if (allowed || permissionObservations([offer, entry])[0]?.chosen !== "allow_once")
          return false;
        allowed = true;
      }
      continue;
    }
    if (method === undefined && id === prompt)
      return completed && fields(message.result).stopReason === "end_turn";
    if (params.sessionId !== sessionId) continue;
    const asking = method === permissionMethod;
    if (!asking && method !== "session/update") continue;
    const call = fields(asking ? params.toolCall : params.update);
    const key = readId(call.toolCallId);
    if (!key) continue;
    const current = { ...calls.get(key), ...call };
    const input = fields(current.rawInput);
    const matches =
      current.kind === "execute" && input.command === command && input.args === undefined;
    if (!asking) {
      if (call.sessionUpdate !== "tool_call" && call.sessionUpdate !== "tool_call_update") continue;
      if (key === tool) {
        if (!matches || call.status === "failed" || (call.status === "completed" && !allowed))
          return false;
        if (call.status === "completed") completed = true;
      }
      if (calls.has(key) || calls.size < maxListed) calls.set(key, current);
      continue;
    }
    const parent = params.requestId ?? fields(params._meta).requestId;
    if (!matches || (parent !== undefined && parent !== prompt)) continue;
    if (
      offer ||
      !rpcId(id) ||
      current.status === "completed" ||
      current.status === "failed" ||
      !Array.isArray(params.options)
    )
      return false;
    if (params.options.length > maxListed) return false;
    const ids = params.options.map((o: unknown) => fields(o).optionId);
    if (ids.some((id: unknown) => !readId(id)) || new Set(ids).size !== ids.length) return false;
    if (!calls.has(key) && calls.size >= maxListed) return false;
    calls.set(key, current);
    offer = entry;
    tool = key;
  }
  return false;
}

export function copilotReport(log: readonly AcpLogged[], session: string) {
  const entries = log.filter((e) => e.session === session);
  const pending = new Map<unknown, Fields>();
  let sessionId: string | undefined;
  let resumed = false;
  let verified = false;
  let safe = true;
  let initialized = false;
  let prompted = false;
  let resumedPrompt = false;
  let trust = false;
  let background = false;
  let classification = "not reported";
  let capabilities = "not seen";
  for (const { direction, message } of entries) {
    const { method, id } = message;
    const params = fields(message.params);
    if (direction === "to") {
      if (method === "session/prompt") {
        safe &&= verified && !!sessionId && params.sessionId === sessionId;
        if (resumed) resumedPrompt = true;
        else prompted = true;
      }
      if (method === "initialize") {
        pending.clear();
        initialized = false;
        verified = false;
        const meta = fields(fields(params.clientCapabilities)._meta);
        safe &&= fields(meta["github.com/copilot"]).interactive === true;
      }
      if (method !== undefined && rpcId(id)) {
        if (pending.size >= maxListed) safe = false;
        else pending.set(id, message);
      }
      continue;
    }
    if (method === permissionMethod) {
      const call = fields(params.toolCall);
      trust ||= [call.name, fields(call._meta).kind, fields(params._meta).kind].some(
        (value) =>
          typeof value === "string" &&
          /^(?:trust(?:folder|workspace|project|directory)?|(?:folder|workspace|project|directory)trust)$/i.test(
            value.replace(/[ _-]/g, ""),
          ),
      );
    }
    if (method === "github.com/copilot/sessionEvent" && params.sessionId === sessionId)
      background ||= fields(params.event).type === "background_task.started";
    if (method === "session/update" && params.sessionId === sessionId) {
      const update = fields(params.update);
      if (update.sessionUpdate === "config_option_update") {
        verified = verifiedMode(update);
      }
      if (update.sessionUpdate === "current_mode_update" && update.currentModeId !== "interactive")
        verified = false;
    }
    if (method !== undefined) continue;
    const request = pending.get(id);
    pending.delete(id);
    if (!request) continue;
    const body = fields(message.result);
    const reported = fields(fields(body._meta)["github.com/copilot"]).interactive;
    if (typeof reported === "boolean") {
      classification = reported ? "interactive" : "automation";
      safe &&= reported;
    }
    if (request.method === "initialize") {
      const facts = readInitialize(body)?.facts;
      initialized = body.protocolVersion === 1;
      if (facts) capabilities = JSON.stringify({ ...facts, sessionCapabilities: undefined });
    }
    if (request.method === "session/new") {
      safe &&= initialized && sessionId === undefined;
      initialized = false;
      sessionId = readId(body.sessionId);
    } else if (request.method === "session/resume" || request.method === "session/load") {
      resumed = !!sessionId && fields(request.params).sessionId === sessionId;
      safe &&= initialized && resumed;
      initialized = false;
    } else if (
      request.method !== "session/set_config_option" &&
      request.method !== "session/set_mode"
    )
      continue;
    verified = verifiedMode(body);
  }
  const handshake = readHandshake(entries);
  const checks: CheckResult[] = [
    result(
      "interactive mode and policy",
      safe && verified && prompted && resumedPrompt ? [] : ["unverified opening, resume or policy"],
      "interactive, sandbox off and allow_all off on the new and resumed session",
    ),
    result(
      "command permission",
      sessionId && commandAllowed(entries, session, sessionId)
        ? []
        : ["no matching one-off grant and completion, pre-authorisation is inconclusive"],
      "matched allow_once to the completed command",
    ),
  ];
  const notes = [
    `Protocol version: ${handshake.protocolVersion ?? "not seen"}`,
    `Capabilities: ${capabilities}`,
    `Explicit client classification: ${classification}`,
    `Folder trust request: ${trust ? "observed" : "not observed"}`,
    `Background work: ${background ? "observed" : "not observed"}`,
    ...approvalNotes(entries, copilot),
  ]
    .slice(0, maxListed)
    .map((note) => cut(note, maxTextLength));
  return { checks, notes };
}
