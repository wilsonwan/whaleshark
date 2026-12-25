import { randomUUID } from "node:crypto";
import type { AcpHooks } from "../apps/server/src/acp-hooks.ts";
import { firstTitle } from "../apps/server/src/session-title.ts";
import type { ClientConnection, TimelineItem } from "../packages/protocol/src/index.ts";
import { answerUntil, type AnswerOptions } from "./acp-approvals-check.ts";
import type { AcpLogged } from "./acp-check-support.ts";
import { judgement } from "./acp-conversation-check.ts";
import { isFields, turnTools, type CheckView, type Fields } from "./claude-code-check.ts";

export function refined(title: string | undefined, text: string) {
  return !!title?.trim() && title !== firstTitle(text) && title.trim().split(/\s+/u).length >= 2;
}

function mcpCall(item: TimelineItem): TimelineItem {
  if (
    item.kind !== "tool" ||
    item.tool.kind !== "other" ||
    item.tool.name !== "call_mcp_tool" ||
    !item.tool.input
  )
    return item;
  try {
    const args: unknown = JSON.parse(item.tool.input);
    if (
      isFields(args) &&
      typeof args.ServerName === "string" &&
      /^whaleshark[0-9a-f]{20}$/u.test(args.ServerName) &&
      typeof args.ToolName === "string" &&
      isFields(args.Arguments)
    )
      return {
        ...item,
        tool: {
          ...item.tool,
          name: "whaleshark." + args.ToolName,
          input: JSON.stringify(args.Arguments),
        },
      };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return item;
}

export function secretResult(timeline: readonly TimelineItem[], length: number | undefined) {
  const items = timeline.map(mcpCall);
  const calls = items.filter(
    (item) =>
      item.kind === "tool" &&
      item.tool.kind === "other" &&
      /^whaleshark(?:__|\.)(?:find_tools|ask_for_secret)$/u.test(item.tool.name),
  );
  const matches = (item: TimelineItem | undefined, name: string, key: string, value: string) => {
    if (
      item?.kind !== "tool" ||
      item.status !== "done" ||
      item.tool.kind !== "other" ||
      !["whaleshark__" + name, "whaleshark." + name].includes(item.tool.name) ||
      !item.tool.input
    )
      return false;
    try {
      const input: unknown = JSON.parse(item.tool.input);
      return (
        isFields(input) &&
        input[key] === value &&
        (name !== "ask_for_secret" || item.tool.output?.includes("[secret]") === true)
      );
    } catch (caught) {
      if (!(caught instanceof SyntaxError)) throw caught;
      return false;
    }
  };
  const requests = items.filter(
    (item) => item.kind === "request" && item.details.kind === "secret",
  );
  const [request] = requests;
  return (
    length !== undefined &&
    calls.length === 2 &&
    matches(calls[0], "find_tools", "query", "ask_for_secret") &&
    matches(calls[1], "ask_for_secret", "label", "check") &&
    requests.length === 1 &&
    request?.kind === "request" &&
    request.details.kind === "secret" &&
    request.details.label === "check" &&
    request.outcome === "answered" &&
    items.indexOf(request) > items.indexOf(calls[1]!) &&
    items.findIndex((item) => item.kind === "agent" && item.text.trim()) > items.indexOf(request) &&
    items
      .filter((item) => item.kind === "agent")
      .map((item) => item.text)
      .join("")
      .trim() === String(length)
  );
}

export function messageEvidence(
  entries: readonly AcpLogged[],
  session: string,
  prompt: string,
  text: string,
  hooks: AcpHooks,
) {
  let reference: unknown;
  let turn: unknown;
  let permission: Fields | undefined;
  let once: unknown;
  let pending = false;
  let selected = false;
  let finished = false;
  let notice = false;
  let ambiguous = false;
  let collision = false;
  for (const entry of entries) {
    if (entry.session !== session) continue;
    const { message, direction } = entry;
    const params = isFields(message.params) ? message.params : {};
    if (direction === "to" && message.method === "session/prompt") {
      if (turn !== undefined) ambiguous = true;
      if (
        Array.isArray(params.prompt) &&
        params.prompt.some(
          (part: unknown) => isFields(part) && part.type === "text" && part.text === prompt,
        )
      ) {
        reference = params.sessionId;
        turn = message.id;
      }
      continue;
    }
    if (turn === undefined || typeof reference !== "string") continue;
    if (direction === "to") {
      if (!pending || !permission || message.id !== permission.id || message.method !== undefined)
        continue;
      pending = false;
      const outcome = isFields(message.result) && message.result.outcome;
      if (
        isFields(outcome) &&
        outcome.outcome === "selected" &&
        outcome.optionId === once &&
        typeof once === "string"
      )
        selected = true;
      continue;
    }
    if (
      pending &&
      permission &&
      ((message.method === "$/cancel_request" && params.requestId === permission.id) ||
        (message.method !== undefined && message.id === permission.id))
    )
      pending = false;
    if (message.method === undefined && message.id === turn) {
      finished = isFields(message.result) && message.result.stopReason === "end_turn";
      break;
    }
    if (params.sessionId !== reference) continue;
    if (message.method === "session/update" && isFields(params.update)) {
      const update = params.update;
      if (update.sessionUpdate === "notice") {
        if (update.title === text || update.description === text) notice = true;
        if (
          /collis|conflict|duplicate|already exists/iu.test(
            String(update.title) + " " + String(update.description),
          )
        )
          collision = true;
      }
    }
    if (message.method !== "session/request_permission") continue;
    const call = params.toolCall;
    if (
      !isFields(call) ||
      typeof call.toolCallId !== "string" ||
      !call.toolCallId ||
      !isFields(call.rawInput) ||
      call.rawInput.text !== text ||
      !Array.isArray(params.options) ||
      (params.requestId !== undefined && params.requestId !== turn) ||
      (isFields(params._meta) &&
        params._meta.requestId !== undefined &&
        params._meta.requestId !== turn)
    )
      continue;
    if (permission) ambiguous = true;
    permission = message;
    pending = typeof message.id === "string" ? !!message.id : Number.isSafeInteger(message.id);
    const origin = hooks.mcpTool?.(call);
    if (origin?.server !== "whaleshark" || origin.tool !== "show_message") continue;
    const options = params.options.filter(isFields);
    const allows = options.filter(
      (option) => option.kind === "allow_once" && typeof option.name === "string",
    );
    const id = allows[0]?.optionId;
    if (allows.length === 1 && options.filter((option) => option.optionId === id).length === 1)
      once = id;
  }
  return {
    endpoint: finished && !notice && !ambiguous,
    collision,
    requested: !!permission,
    advance: selected && !ambiguous && finished,
  };
}

export async function checkTools(
  client: Pick<ClientConnection, "call">,
  view: CheckView,
  hooks: AcpHooks,
  session: string,
  person: AnswerOptions,
  read: () => Promise<readonly AcpLogged[]>,
  resumed: boolean,
  announce?: (name: string) => void,
) {
  const results: ReturnType<typeof judgement>[] = [];
  if (!hooks.tools)
    return resumed
      ? []
      : [
          judgement("HTTP MCP tools", "unsupported"),
          judgement("relayed MCP servers", "unsupported"),
        ];
  const turns = turnTools(client, view, session, person.timing, announce);
  async function message(name: string, ask = false) {
    const text = "ACP check " + randomUUID();
    const prompt =
      'Use Whaleshark show_message exactly once with text "' +
      text +
      '". Do not use other tools. Reply only with done.';
    const { since, seq } = await turns.begin(name, prompt);
    const answered = await answerUntil(
      client,
      view,
      session,
      since,
      turns.settledAfter(seq),
      person,
    );
    const items = view.itemsAfter(since);
    const evidence = messageEvidence(await read(), session, prompt, text, hooks);
    const shown =
      view.state === "done" &&
      evidence.endpoint &&
      items.some((item) => item.kind === "notice" && item.text === text);
    results.push(judgement(name, shown));
    if (evidence.collision) results.push(judgement("MCP name collision observed", false));
    if (ask) {
      const personAnswered = items.some(
        (item) =>
          item.kind === "request" && item.details.kind === "approval" && answered.has(item.request),
      );
      const label = personAnswered
        ? "show_message answered by a person"
        : evidence.requested
          ? "verified advance permission"
          : "no show_message permission requested";
      results.push(
        judgement(label, shown && evidence.advance && !personAnswered ? true : "unverified"),
      );
    }
  }
  if (!resumed) {
    await message("show_message");
    results.push(
      judgement("relayed MCP servers", hooks.relayedServers ? "unverified" : "unsupported"),
    );
    if (hooks.toolArgs?.length)
      results.push(judgement("whether the supplied tool arguments are required", "unverified"));
    return results;
  }
  await message("show_message after resume");
  const name = "discover and use ask_for_secret";
  const { since, seq } = await turns.begin(
    name,
    "Use Whaleshark find_tools with query ask_for_secret to discover ask_for_secret. Call it with label check. Reply only with the number of characters as digits. Never repeat the value.",
  );
  let length: number | undefined;
  await answerUntil(client, view, session, since, turns.settledAfter(seq), person, (value) => {
    length = value;
  });
  results.push(
    judgement(name, view.state === "done" && secretResult(view.itemsAfter(since), length)),
  );
  if (hooks.modes?.ask) {
    await client.call("sessions.setMode", { session, mode: "ask" });
    await message("show_message in ask", true);
  } else results.push(judgement("show_message in ask", "unsupported"));
  return results;
}
