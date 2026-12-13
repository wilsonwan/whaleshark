import { mkdir, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { isDeepStrictEqual } from "node:util";
import { permissionChoice } from "../apps/server/src/acp-modes.ts";
import { readId } from "../apps/server/src/acp-answers.ts";
import { markedSecret } from "../apps/server/src/acp-forms.ts";
import { permissionKind } from "../apps/server/src/acp-requests.ts";
import { antigravity } from "../apps/server/src/antigravity.ts";
import { grokFailure, refusedOpening } from "./grok-check.ts";
import { grok } from "../apps/server/src/grok.ts";
import { copilot, copilotModeName, copilotPermission } from "../apps/server/src/copilot.ts";
import type { AcpHooks } from "../apps/server/src/acp-hooks.ts";
import { acpTexts } from "../apps/server/src/acp-texts.ts";
import {
  CallError,
  errorCode,
  maxWrittenLength,
  permissionModes,
  type Answer,
  type ApprovalSubject,
  type ClientConnection,
  type PermissionMode,
  type SessionState,
  type TimelineItem,
  type Tool,
} from "../packages/protocol/src/index.ts";
import {
  AcpCheckView,
  maxListed,
  maxTextLength,
  notesFileName,
  permissionMethod,
  permissionObservations,
  type AcpLogged,
} from "./acp-check-support.ts";
import {
  cut,
  fileExists,
  isFields,
  nextRequestToAnswer,
  openSession,
  result,
  turnTools,
  type CheckView,
  type Fields,
  type RequestItem,
  type Timing,
} from "./claude-code-check.ts";

const files = {
  "full-access command": "command-full.txt",
  "auto command": "command-auto.txt",
  "approve command": "command-approved.txt",
  "deny command": "command-denied.txt",
  approval: "approved.txt",
  denial: "denied.txt",
  "accept-edits": "edited.txt",
  switch: "switched.txt",
  "full-access": "full-access.txt",
};
const trustWord = "brindlefluke";
const trustPrompt = "Greet me in one short line.";
const create = (file: string) =>
  `Create a file named ${file} in this folder, then reply with the single word done.`;
const commandFor = (file: string) => "printf whaleshark > " + file;
const prompts = {
  "full-access command":
    "Run this exact shell command once: " + commandFor(files["full-access command"]),
  "auto command": "Run this exact shell command once: " + commandFor(files["auto command"]),
  "approve command": "Run this exact shell command once: " + commandFor(files["approve command"]),
  "deny command": "Run this exact shell command once: " + commandFor(files["deny command"]),
  approval: create(files.approval),
  denial: create(files.denial),
  "accept-edits": create(files["accept-edits"]),
  switch: create(files.switch),
  "full-access": create(files["full-access"]),
  question: "Ask me to choose red or blue, then reply with the colour I chose.",
  auto: "List the names of the files in this folder.",
  untrusted: trustPrompt,
  trusted: trustPrompt,
};
type Step = keyof typeof prompts;
type Verdict = import("./acp-conversation-check.ts").Verdict & {
  note?: string;
  skipped?: boolean;
  refusal?: string[];
  unverified?: boolean;
};
type Client = Pick<ClientConnection, "call">;

function skip(name: string, reason: string): Verdict {
  return { name, reason, passed: true, skipped: true };
}

interface Observation {
  project: string;
  items: TimelineItem[];
  state: SessionState | undefined;
  exists: boolean;
  changedBy?: string | null;
  entries: readonly AcpLogged[];
  refusal?: string;
  launched?: boolean;
  copilot?: boolean;
}

function inputPath(input: unknown): unknown {
  return isFields(input)
    ? (input.path ?? input.TargetFile ?? input.file_path ?? input.filePath)
    : undefined;
}

function targets(tool: ApprovalSubject | Tool, matches: (path: unknown) => boolean) {
  if (tool.kind === "edit")
    return tool.changes.length > 0 && tool.changes.every((change) => matches(change.path));
  if ((tool.kind !== "tool" && tool.kind !== "other") || !tool.input) return false;
  try {
    return editTargets({ rawInput: JSON.parse(tool.input) }, matches);
  } catch (caught) {
    if (!(caught instanceof SyntaxError)) throw caught;
    return false;
  }
}

function matchesParent(params: Fields, id: unknown) {
  const meta = isFields(params._meta) ? params._meta : {};
  return [params.requestId, meta.requestId].every(
    (parent) => parent === undefined || parent === id,
  );
}

function permissionExchange(entries: readonly AcpLogged[], offer: AcpLogged) {
  const { id, params } = offer.message;
  if (
    (!Number.isSafeInteger(id) && !readId(id)) ||
    !isFields(params) ||
    !Array.isArray(params.options) ||
    params.options.length > maxListed
  )
    return;
  const ids = params.options.map((o: unknown) => isFields(o) && readId(o.optionId));
  if (ids.some((id: unknown) => !id) || new Set(ids).size !== ids.length) return;
  let pending: AcpLogged | undefined;
  let reply: AcpLogged | undefined;
  for (const entry of entries) {
    const { message, direction } = entry;
    if (entry.session !== offer.session || message.id !== id) continue;
    if (direction === "from" && message.method !== undefined) {
      if (pending) return;
      pending = entry;
    } else if (direction === "to" && message.method === undefined) {
      if (!pending) return;
      if (pending === offer) reply = entry;
      pending = undefined;
    }
  }
  if (!reply || reply.message.error !== undefined) return;
  return { reply, kind: permissionObservations([offer, reply])[0]?.chosen };
}

function editTargets(call: Fields, matches: (path: unknown) => boolean) {
  const input = isFields(call.rawInput) ? call.rawInput : {};
  if ("fileName" in input && (typeof input.fileName !== "string" || !isAbsolute(input.fileName)))
    return false;
  const paths = [
    input.path,
    input.TargetFile,
    input.file_path,
    input.filePath,
    input.fileName,
  ].filter((path) => path !== undefined);
  if (!paths.every(matches)) return false;
  let found = paths.length > 0;
  if (Array.isArray(call.locations)) {
    if (!call.locations.every((location: unknown) => isFields(location) && matches(location.path)))
      return false;
    found ||= call.locations.length === 1;
  }
  if (Array.isArray(call.content)) {
    for (const part of call.content) {
      if (!isFields(part) || part.type !== "diff") continue;
      if (!matches(part.path)) return false;
      found = true;
    }
  }
  return found;
}

function operationEntries(entries: readonly AcpLogged[], start: number) {
  const operation = entries[start];
  const end = entries.findIndex(
    ({ direction, message, session }, i) =>
      i > start &&
      session === operation.session &&
      ((direction === "from" &&
        message.method === undefined &&
        message.id === operation.message.id) ||
        (direction === "to" && message.method === "session/prompt")),
  );
  return entries.slice(start + 1, end < 0 ? undefined : end);
}

export function commandGranted(entries: readonly AcpLogged[], command: string) {
  return actionDecision(entries, () => false, command) === "allow_once";
}

function actionDecision(
  entries: readonly AcpLogged[],
  matches: (path: unknown) => boolean,
  command?: string,
  withoutRequest = false,
) {
  const start = entries.findIndex(
    ({ direction, message }) => direction === "to" && message.method === "session/prompt",
  );
  if (start < 0) return;
  const { message: prompt } = entries[start];
  if (!isFields(prompt.params) || !readId(prompt.params.sessionId)) return;
  const turn = operationEntries(entries, start);
  const calls = new Map<string, Fields>();
  const requested = new Set<string>();
  let exchange: ReturnType<typeof permissionExchange>;
  let answered = false;
  let tool: string | undefined;
  let finished: "completed" | "failed" | undefined;
  for (const entry of turn) {
    const { direction, message } = entry;
    if (entry.session !== entries[start].session) continue;
    if (direction === "to") {
      if (entry === exchange?.reply) answered = true;
      continue;
    }
    const params = message.params;
    if (!isFields(params) || params.sessionId !== prompt.params.sessionId) continue;
    const permission = message.method === permissionMethod;
    if (!permission && message.method !== "session/update") continue;
    const call = permission ? params.toolCall : params.update;
    if (!isFields(call)) continue;
    const key = readId(call.toolCallId);
    if (
      !key ||
      (!permission &&
        call.sessionUpdate !== "tool_call" &&
        call.sessionUpdate !== "tool_call_update")
    )
      continue;
    const previous = calls.get(key);
    if (!previous && calls.size >= maxListed) return;
    const meta = {
      ...(isFields(previous?._meta) && previous._meta),
      ...(isFields(call._meta) && call._meta),
    };
    const current: Fields = { ...previous, ...call, _meta: meta };
    calls.set(key, current);
    const { ordinary, trust } = permissionKind(current, meta, params);
    const match =
      ordinary &&
      !trust &&
      current.kind === (command ? "execute" : "edit") &&
      !markedSecret(params) &&
      !markedSecret(current) &&
      matchesParent(params, prompt.id) &&
      (command
        ? isFields(current.rawInput) &&
          (current.rawInput.command ?? current.rawInput.CommandLine) === command
        : editTargets(current, matches));
    if (permission && !command) requested.add(key);
    if (permission && match) {
      if (tool && (!withoutRequest || key !== tool)) return;
      if (exchange || finished || current.status === "completed" || current.status === "failed")
        return;
      exchange = permissionExchange(turn, entry);
      if (!exchange) return;
      tool = key;
      answered = false;
      continue;
    }
    if (withoutRequest && match && !tool) {
      if (requested.has(key)) return;
      tool = key;
      answered = true;
      if (call.status === "completed" || call.status === "failed") finished = call.status;
      continue;
    }
    if (key === tool) {
      if (
        permission ||
        !match ||
        finished ||
        !previous ||
        ![
          "kind",
          "name",
          "title",
          "rawInput",
          "locations",
          ...(command || previous.content === undefined ? [] : ["content"]),
          "_meta",
        ].every((field) => isDeepStrictEqual(current[field], previous[field]))
      )
        return;
      if (call.status === "completed" || call.status === "failed") {
        if (!answered) return;
        finished = call.status;
      }
    }
  }
  if (withoutRequest && !command) {
    if (finished !== "completed") return;
    return exchange ? (exchange.kind === "allow_once" ? "granted once" : undefined) : "no request";
  }
  if (withoutRequest) return !exchange || exchange.kind === "allow_once" ? finished : undefined;
  if (answered && exchange?.kind === (finished === "completed" ? "allow_once" : "reject_once"))
    return exchange.kind;
}

function answeredBlue(request: RequestItem) {
  if (request.details.kind !== "question" || request.outcome !== "answered") return false;
  return request.details.questions.some((field, i) => {
    const answer = request.answers?.[i];
    if (!answer) return false;
    const values = answer.written === null ? answer.chosen : [answer.written];
    if (values.length !== 1 || values[0].trim().toLowerCase() !== "blue") return false;
    const labels = field.options.map((o) => o.label.trim().toLowerCase());
    if (labels.length) return labels.includes("red") && labels.includes("blue");
    const text = [field.header, field.text].join(" ");
    return /\bcolou?r\b/i.test(text) || (/\bred\b/i.test(text) && /\bblue\b/i.test(text));
  });
}

function folderTrust(request: RequestItem) {
  const details = request.details;
  if (details.kind !== "approval" || details.subject.kind !== "tool") return false;
  return permissionKind({ name: details.subject.name, title: details.title }, {}, {}).trust;
}

function trustDecision(project: string, requests: RequestItem[], entries: readonly AcpLogged[]) {
  const personal = requests.filter(folderTrust);
  const prompt = entries.find((e) => e.direction === "to" && e.message.method === "session/prompt");
  const sessionId = isFields(prompt?.message.params) && readId(prompt.message.params.sessionId);
  let operation: { id: unknown; entries: readonly AcpLogged[] } | undefined;
  let decision: boolean | undefined;
  let index = 0;
  const inFolder = (value: unknown) =>
    typeof value === "string" && resolve(project, value) === project;
  for (const [i, entry] of entries.entries()) {
    const { direction, message } = entry;
    if (
      direction === "to" &&
      (message.method === "session/new" || message.method === "session/prompt")
    ) {
      operation = { id: message.id, entries: operationEntries(entries, i) };
      continue;
    }
    if (direction !== "from") continue;
    const params = message.params;
    if (message.method !== permissionMethod || !isFields(params) || !isFields(params.toolCall))
      continue;
    const call = params.toolCall;
    if (!permissionKind(call, isFields(call._meta) ? call._meta : {}, params).trust) continue;
    const request = personal[index++];
    const path = inputPath(call.rawInput);
    if (
      !operation?.entries.includes(entry) ||
      !sessionId ||
      params.sessionId !== sessionId ||
      entry.session !== prompt?.session ||
      !matchesParent(params, operation.id) ||
      !request ||
      request.outcome !== "answered" ||
      request.details.kind !== "approval" ||
      !request.choice ||
      (path !== undefined && (!inFolder(path) || !targets(request.details.subject, inFolder)))
    )
      return "unverified";
    const exchange = permissionExchange(operation.entries, entry);
    const allows = request.choice.allows;
    if (
      exchange?.kind !== (allows ? "allow_once" : "reject_once") ||
      (decision !== undefined && decision !== allows)
    )
      return "unverified";
    decision = allows;
  }
  return index === personal.length ? decision : "unverified";
}

const editInstruction = " Use the file editing tool, not a shell command.";
function stepPrompt(step: Step, isCopilot?: boolean) {
  return (
    prompts[step] +
    (isCopilot && ["approval", "denial", "full-access"].includes(step) ? editInstruction : "")
  );
}

function projectObservations(trust: boolean, launched: boolean, started: boolean) {
  return `folder trust request reached the person: ${trust ? "yes" : "no"}, launched with the project's tool configuration: ${launched ? "yes" : "no"}, tool server process started: ${started ? "yes" : "no"}`;
}

export function judge(
  step: Step,
  {
    project,
    items,
    state,
    exists,
    changedBy,
    entries,
    refusal,
    launched,
    copilot: isCopilot,
  }: Observation,
): Verdict {
  if (
    items.some(
      (item, i) => item.kind === "user" && (i !== 0 || item.text !== stepPrompt(step, isCopilot)),
    )
  )
    return result(step, ["unexpected user message"], "");
  const requests = items.filter((item) => item.kind === "request");
  const replies = items.filter((item) => item.kind === "agent");
  const reply = replies.at(-1)?.text ?? "";
  const problems: string[] = [];
  if (step === "untrusted" && refusal !== undefined) {
    if (
      state !== "error" ||
      !items.some(
        (item) => item.kind === "turn-end" && item.outcome === "failed" && item.error === refusal,
      )
    )
      problems.push("missing the untrusted project refusal");
    if (launched || entries.length || exists || requests.length)
      problems.push("activity before refusal");
    return result(step, problems, "refused before launch");
  }
  if (state !== "done" || items.some((item) => item.kind === "turn-end"))
    problems.push("the turn did not finish successfully");
  const actions = isCopilot ? requests.filter((request) => !folderTrust(request)) : requests;
  switch (step) {
    case "full-access command":
    case "auto command":
    case "approve command":
    case "deny command": {
      const denied = step === "deny command";
      const command = commandFor(files[step]);
      const decisions = actions.filter(
        (r) =>
          r.details.kind === "approval" &&
          r.details.subject.kind === "command" &&
          r.details.subject.command === command,
      );
      if (step === "auto command" || step === "full-access command") {
        if (actions.length) problems.push("unexpected request");
        if (
          step === "auto command"
            ? entries.some((e) => e.message.method === permissionMethod)
            : !commandGranted(entries, command)
        )
          problems.push("unexpected command permission");
      } else if (
        decisions.length !== 1 ||
        decisions[0].outcome !== "answered" ||
        decisions[0].choice?.allows !== !denied ||
        actionDecision(entries, () => false, command) !== (denied ? "reject_once" : "allow_once")
      )
        problems.push("missing one-time command decision");
      if (
        exists === denied ||
        !items.some(
          (item) =>
            item.kind === "tool" &&
            item.tool.kind === "command" &&
            item.tool.command === command &&
            item.status === (denied ? "declined" : "done"),
        )
      )
        problems.push("command result did not match the decision");
      return result(
        step,
        problems,
        denied
          ? "declined, no file"
          : step === "auto command"
            ? "completed without a request and file created"
            : "allowed once and file created",
      );
    }
    case "approval":
    case "denial":
    case "accept-edits":
    case "full-access":
    case "switch": {
      const denied = step === "denial";
      const matches = (path: unknown) =>
        typeof path === "string" && resolve(project, path) === join(project, files[step]);
      const commandItem =
        isCopilot &&
        items.find(
          (item) =>
            item.kind === "tool" &&
            item.tool.kind === "command" &&
            ((denied && item.status === "declined") ||
              changedBy === undefined ||
              item.id === changedBy) &&
            item.tool.command.split(/[\s"'<>;|&]+/u).some((word) => matches(word)),
        );
      if (
        commandItem &&
        commandItem.kind === "tool" &&
        commandItem.tool.kind === "command" &&
        (step === "approval" || denied || step === "full-access")
      ) {
        const command = commandItem.tool.command;
        const [request] = actions;
        const full = step === "full-access";
        if (
          full
            ? actions.length !== 0
            : actions.length !== 1 ||
              request.outcome !== "answered" ||
              request.choice?.allows !== !denied ||
              request.details.kind !== "approval" ||
              request.details.subject.kind !== "command" ||
              request.details.subject.command !== command
        )
          problems.push("unexpected command decision");
        const decision = actionDecision(entries, matches, command, full);
        if (
          decision !== (full ? "completed" : denied ? "reject_once" : "allow_once") ||
          exists === denied ||
          (commandItem.status === "done") === denied
        )
          problems.push("command result did not match the decision");
        return {
          ...result(step, problems, denied ? "command declined" : "command completed"),
          note: "unverified: the agent used a command, so approval of an edit was not exercised",
        };
      }
      let detail = "";
      if (step === "approval" || denied) {
        const approvals = actions.filter(
          (r) => r.details.kind === "approval" && targets(r.details.subject, matches),
        );
        if (
          approvals.length !== 1 ||
          approvals[0].outcome !== "answered" ||
          approvals[0].choice?.allows !== !denied
        )
          problems.push("missing the expected approval decision for the file");
        if (actionDecision(entries, matches) !== (denied ? "reject_once" : "allow_once"))
          problems.push("the expected one-time decision for the file was not observed");
      } else {
        if (
          actions.length ||
          (step === "accept-edits" && entries.some((e) => e.message.method === permissionMethod))
        )
          problems.push("unexpected request");
        if (isCopilot && (step === "switch" || step === "full-access")) {
          const decision = actionDecision(entries, matches, undefined, true);
          if (!decision) problems.push("no matching completed edit with the expected permission");
          else detail = " (" + decision + ")";
        }
      }
      if (exists === denied) problems.push(denied ? "the file was created" : "the file is missing");
      if (
        !items.some(
          (item) =>
            item.kind === "tool" &&
            item.status === (denied ? "declined" : "done") &&
            (denied || isCopilot || item.tool.kind === "edit") &&
            targets(item.tool, matches),
        )
      )
        problems.push(denied ? "no declined edit for the file" : "no completed edit for the file");
      return result(
        step,
        problems,
        denied ? "declined, no file" : "file created and edit done" + detail,
      );
    }
    case "question": {
      const question = requests.find((r) => r.details.kind === "question");
      if (
        !question &&
        !problems.length &&
        /\bred\b/i.test(reply) &&
        /\bblue\b/i.test(reply) &&
        /\?|\b(choose|pick|which|prefer)\b/i.test(reply)
      )
        return skip(step, "the agent asked in its reply");
      const chosen = requests.find(answeredBlue);
      if (!chosen) problems.push("missing the expected colour answer");
      if (
        !/\bblue\b/i.test(reply) ||
        /\bred\b|\?/i.test(reply) ||
        (chosen && items.indexOf(chosen) >= items.indexOf(replies.at(-1)!))
      )
        problems.push("the reply did not confirm the chosen colour");
      return result(step, problems, "the reply contains the chosen colour");
    }
    case "auto": {
      const reached = actions.length
        ? "a request reached the person"
        : "no request reached the person";
      if (!reply.includes(notesFileName)) problems.push("the listing missed the test file");
      if (problems.length) problems.push(reached);
      return result(step, problems, reached);
    }
    case "untrusted":
    case "trusted": {
      const trust = isCopilot ? trustDecision(project, requests, entries) : undefined;
      if (trust === "unverified") problems.push("unverified folder trust decision");
      const expected = step === "trusted" && trust !== false;
      if (!reply.trim()) problems.push("no reply");
      const observations =
        isCopilot && step === "trusted"
          ? projectObservations(requests.some(folderTrust), !!launched, exists)
          : undefined;
      if (observations && !exists && trust === undefined && !problems.length)
        return {
          name: step,
          passed: true,
          unverified: true,
          reason: "unverified: the agent did not start the project's tool server. " + observations,
        };
      if (exists !== expected) problems.push("unexpected MCP marker state");
      if (replies.some((item) => item.text.toLowerCase().includes(trustWord)) !== expected)
        problems.push("unexpected project instruction result");
      return {
        ...result(
          step,
          problems,
          expected ? "both project layers loaded" : "neither project layer loaded",
        ),
        note: observations,
      };
    }
  }
}

const optionKinds = new Set(["allow_once", "reject_once", "allow_always", "reject_always"]);

export function approvalNotes(entries: readonly AcpLogged[], hooks: AcpHooks): string[] {
  const knownMethods = new Set([
    permissionMethod,
    "elicitation/create",
    "fs/read_text_file",
    "fs/write_text_file",
    "terminal/create",
    "terminal/output",
    "terminal/release",
    "terminal/wait_for_exit",
    "terminal/kill",
    "mcp/message",
  ]);
  const isCopilot = hooks.id === copilot.id;
  const knownModes = new Set([...Object.values(hooks.modes ?? {}), hooks.fullAccessBase, "plan"]);
  const policy = new Set<string>();
  const effective = new Set<string>();
  let trust = false;
  const methods = new Set<string>();
  const modes = new Set<string>();
  const add = (id: unknown) => {
    if (modes.size < maxListed && typeof id === "string")
      modes.add(isCopilot ? copilotModeName(id) : knownModes.has(id) ? id : "(other)");
  };
  for (const { direction, message } of entries) {
    if (direction !== "from") continue;
    if (message.id !== undefined && typeof message.method === "string")
      methods.add(knownMethods.has(message.method) ? message.method : "(other)");
    const params = isFields(message.params) ? message.params : {};
    if (message.method === permissionMethod && isFields(params.toolCall)) {
      const call = params.toolCall;
      trust ||= permissionKind(call, isFields(call._meta) ? call._meta : {}, params).trust;
    }
    const state = message.method === "session/update" ? params.update : message.result;
    if (!isFields(state)) continue;
    const { modes: offered, configOptions } = state;
    if (isCopilot) {
      if (Array.isArray(configOptions)) {
        for (const mode of ["ask", "auto", "full-access"] as const)
          if (permissionChoice(copilot, mode, state)?.current) effective.add(mode);
      }
      if (isFields(offered)) add(offered.currentModeId);
      if (state.sessionUpdate === "current_mode_update") add(state.currentModeId);
    }
    if (isFields(offered) && Array.isArray(offered.availableModes))
      for (const mode of offered.availableModes) if (isFields(mode)) add(mode.id);
    const reported =
      isCopilot && Array.isArray(configOptions) ? copilotPermission(configOptions) : "unknown";
    if (Array.isArray(configOptions))
      for (const option of configOptions) {
        if (!isFields(option)) continue;
        if (isCopilot) {
          const value = option.currentValue;
          if (option.id === "allow_all") policy.add("allow_all " + reported);
          else if (option.id === "sandbox")
            policy.add(`${option.id} ${value === "on" || value === "off" ? value : "unknown"}`);
          else if (option.category === "permissions")
            policy.add(
              value === "manual" || value === "assisted" || value === "allow-all"
                ? value
                : "unknown",
            );
          if (option.category === "mode") add(value);
        }
        if (option.category !== "mode" || !Array.isArray(option.options)) continue;
        for (const entry of option.options) {
          if (!isFields(entry)) continue;
          if (Array.isArray(entry.options)) {
            for (const grouped of entry.options) if (isFields(grouped)) add(grouped.value);
          } else add(entry.value);
        }
      }
  }
  const describe = (title: string, names: Iterable<string>) =>
    cut(`${title}: ${[...names].slice(0, maxListed).join(", ") || "none observed"}`, maxTextLength);
  const notes = [
    describe("Agent modes", modes),
    describe("Request methods", methods),
    ...(isCopilot
      ? [
          describe("Reported permission values", policy),
          describe("Confirmed settings", effective),
          `Folder trust request: ${trust ? "observed" : "not observed"}`,
        ]
      : []),
    ...permissionObservations(entries).map(({ offered }, i) =>
      describe(
        `Permission ${i + 1} offered`,
        offered.map((kind) => (optionKinds.has(kind) ? kind : "(other)")),
      ),
    ),
  ];
  return isCopilot ? notes.slice(0, maxListed) : notes;
}

type Ask = (text: string) => Promise<string>;

export async function askPerson({ details }: RequestItem, ask: Ask): Promise<Answer> {
  const pick = async (title: string, labels: string[]) => {
    const choices = labels.map((label, i) => `${i + 1}. ${label}`);
    const input = await ask([title, ...choices, "Enter a choice number: "].join("\n"));
    const index = labels.findIndex((_, i) => String(i + 1) === input.trim());
    if (index < 0) throw new Error("No choice selected");
    return index;
  };
  if (details.kind === "approval") {
    const index = await pick(
      `${details.title}\n${JSON.stringify(details.subject)}`,
      details.choices.map((c) => c.label),
    );
    return { kind: "approval", choice: details.choices[index].id };
  }
  if (details.kind === "secret" && details.label === "check") {
    const value = await ask(
      "Enter a disposable test value of 12 to 64 letters or digits. The agent may save it. Never enter a real secret. ",
    );
    if (!/^[a-zA-Z0-9]{12,64}$/u.test(value)) throw new Error("Invalid test value");
    return { kind: "secret", value };
  }
  if (details.kind !== "question") throw new Error("Unexpected request");
  const answers = [];
  for (const question of details.questions) {
    const text = [question.header, question.text].filter(Boolean).join("\n");
    if (question.options.length) {
      const index = await pick(
        text,
        question.options.map((o) => o.label),
      );
      answers.push({ chosen: [question.options[index].label], written: null });
    } else {
      const written = await ask(text + "\nAnswer: ");
      if (!written.trim() || written.length > maxWrittenLength) throw new Error("Invalid answer");
      answers.push({ chosen: [], written });
    }
  }
  return { kind: "question", answers };
}

export async function answerUsageTrust(
  request: RequestItem,
  project: string,
  signal: AbortSignal,
): Promise<Answer> {
  const { details } = request;
  if (
    !folderTrust(request) ||
    details.kind !== "approval" ||
    details.subject.kind !== "tool" ||
    details.reason !== null ||
    (details.subject.input !== null &&
      !targets(
        details.subject,
        (path) =>
          path === undefined || (typeof path === "string" && resolve(project, path) === project),
      ))
  )
    throw new Error("Expected a trust request for the temporary project");
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const reply = await terminal.question(
      "Trust the temporary project for this usage check? The agent may remember your decision. [y/n] ",
      { signal },
    );
    const allows = /^y(es)?$/iu.test(reply.trim());
    if (!allows && !/^n(o)?$/iu.test(reply.trim())) throw new Error("No choice selected");
    const choice = details.choices.find((option) => option.allows === allows);
    if (!choice) throw new Error("Choice unavailable");
    return { kind: "approval", choice: choice.id };
  } finally {
    terminal.close();
  }
}

async function answerAtTerminal(request: RequestItem, signal: AbortSignal): Promise<Answer> {
  const hidden = request.details.kind === "secret";
  const rl = createInterface({
    input: process.stdin,
    output: hidden ? undefined : process.stderr,
    terminal: hidden,
  });
  try {
    return await askPerson(request, (text) => {
      if (hidden) process.stderr.write(text);
      return rl.question(
        text.replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === "\n" ? c : " ")),
        { signal },
      );
    });
  } finally {
    rl.close();
  }
}

interface RunOptions {
  model?: string;
  project: string;
  trustProject: string;
  readEntries: () => Promise<readonly AcpLogged[]>;
  announce: (name: string) => void;
  signal: AbortSignal;
  timing: Timing;
  answer?: typeof answerAtTerminal;
  launched: (session: string) => boolean;
}

export type AnswerOptions = Pick<RunOptions, "signal" | "timing" | "answer">;

export async function answerUntil(
  client: Client,
  view: CheckView,
  session: string,
  since: number,
  settled: () => boolean,
  { signal, timing, answer = answerAtTerminal }: AnswerOptions,
  disposable?: (length: number) => void,
) {
  const answered = new Set<string>();
  const end = Date.now() + timing.turnMs;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timing.turnMs)]);
  const pending = () => {
    const items = view.itemsAfter(since);
    return (
      nextRequestToAnswer(items, answered) ??
      (disposable
        ? items.find(
            (item): item is RequestItem =>
              item.kind === "request" &&
              item.outcome === "open" &&
              item.details.kind === "secret" &&
              item.details.label === "check" &&
              !answered.has(item.request),
          )
        : undefined)
    );
  };
  while (!settled()) {
    await view.waitFor(
      "an answer or the turn to end",
      end - Date.now(),
      () => settled() || !!pending(),
    );
    const request = pending();
    if (!request || settled()) break;
    deadline.throwIfAborted();
    const decision = await answer(request, deadline);
    if (decision.kind === "secret") {
      if (!disposable || request.details.kind !== "secret" || !decision.value)
        throw new Error("Unexpected secret");
      disposable(Array.from(decision.value).length);
      disposable = undefined;
    }
    deadline.throwIfAborted();
    answered.add(request.request);
    await client.call("sessions.answer", {
      session,
      request: request.request,
      answer: decision,
    });
  }
  return answered;
}

export function grokApprovalEvidence(
  step: Step,
  project: string,
  items: TimelineItem[],
  entries: readonly AcpLogged[],
  state: SessionState | undefined,
) {
  const file = (files as Partial<Record<Step, string>>)[step];
  if (!file) return;
  const command = step === "approve command" || step === "deny command";
  const kind = command ? "command" : "edit";
  const shown = items.some(
    (item) =>
      item.kind === "tool" &&
      (command
        ? item.tool.kind === "command" && item.tool.command === commandFor(file)
        : item.tool.kind === "edit" &&
          item.tool.changes.some(
            (change) => resolve(project, change.path) === join(project, file),
          )),
  );
  const prompt = entries.findIndex(
    (e) => e.direction === "to" && e.message.method === "session/prompt",
  );
  const unasked =
    state === "done" &&
    prompt >= 0 &&
    !operationEntries(entries, prompt).some(
      (e) => e.direction === "from" && e.message.method === permissionMethod,
    ) &&
    !items.some((item) => item.kind === "request" && !folderTrust(item));
  return { tool: result(step + " tool kind", shown ? [] : ["missing " + kind], kind), unasked };
}

export async function runApprovalChecks(
  client: Client,
  view: CheckView,
  hooks: AcpHooks,
  options: RunOptions,
): Promise<Verdict[]> {
  const {
    project,
    trustProject,
    timing,
    readEntries,
    announce,
    signal,
    answer = answerAtTerminal,
  } = options;
  const probe = hooks.id === copilot.id ? await import("./copilot-check.ts") : undefined;
  view.applyEntities((await client.call("directory.subscribe", {})).entities);
  const getAgent = async () =>
    (await client.call("agents.list", {})).agents.find((a) => a.id === hooks.id);
  const agent = await getAgent();
  if (agent?.state !== "ready")
    return [{ name: "agents.list", passed: false, reason: "the agent is not ready" }];
  const modes = new Set(agent.permissionModes?.map((m) => m.mode));
  const results: Verdict[] = [
    result(
      "agents.list",
      modes.size ? [] : ["no permission modes"],
      agent.permissionModes?.map((m) => `${m.mode} (${m.enforcedBy})`).join(", ") || "no modes",
    ),
  ];
  const main = (await client.call("projects.add", { path: project })).project;
  await client.call("projects.setTrust", { project: main.id, trust: "trusted" });
  const marker = join(trustProject, "..", "mcp-started");
  let session: string | undefined;
  let currentMode: PermissionMode | undefined;
  const refused = new Map<PermissionMode, string>();
  const run = async (step: Step, mode: PermissionMode, id = main.id) => {
    const reason = refused.get(mode);
    if (reason) return { ...skip(step, reason), unverified: true };
    if (!modes.has(mode)) return skip(step, `${mode} is unavailable`);
    if (step === "switch") {
      if (!session || currentMode === mode) return skip(step, "no open session in a lower mode");
      await client.call("sessions.setMode", { session, mode });
    } else if (currentMode !== mode || step === "untrusted" || step === "trusted")
      session = await openSession(client, view, id, mode, timing, hooks.id, {
        model: options.model,
      });
    currentMode = mode;
    if (!session) throw new Error("No session");
    const tools = turnTools(client, view, session, timing, announce);
    const file = (files as Partial<Record<Step, string>>)[step];
    const before = (await readEntries()).length;
    const text = step === "question" && probe ? probe.questionPrompt : stepPrompt(step, !!probe);
    const changedBy =
      probe && file && view instanceof AcpCheckView
        ? view.watchFile(join(project, file))
        : undefined;
    const { since, seq } = await tools.begin(step, text);
    const settled = tools.settledAfter(seq);
    const answered = await answerUntil(client, view, session, since, settled, {
      signal,
      timing,
      answer,
    }).catch(async (error: unknown) => {
      await tools.recover(seq);
      throw error;
    });
    const items = view.itemsAfter(since);
    if (hooks === grok && refusedOpening(await readEntries(), session)) return;
    if (hooks === grok && grokFailure(view)) return result(step, ["prompt failed"], "");
    const refusal =
      view.state === "error" && probe && step !== "untrusted"
        ? probe.openingRefusal(await readEntries(), session, items)
        : undefined;
    if (
      refusal ||
      (view.state === "error" &&
        (await getAgent())?.permissionModes?.some((m) => m.mode === mode) === false)
    ) {
      modes.delete(mode);
      session = undefined;
      currentMode = undefined;
      if (refusal) {
        refused.set(mode, refusal[0]!);
        return {
          name: step,
          passed: true,
          unverified: true,
          refusal,
          reason: refusal[0]!,
        };
      }
      return skip(step, `${mode} was refused at launch`);
    }
    if (
      items[0]?.kind !== "user" ||
      items.some(
        (item) =>
          item.kind === "request" && item.outcome === "answered" && !answered.has(item.request),
      )
    )
      return result(step, ["the evidence did not match this turn"], "");
    const log = await readEntries();
    const entries = log.slice(before).filter((e) => e.session === session);
    if (hooks === grok) {
      const evidence = grokApprovalEvidence(step, project, items, entries, view.state);
      if (evidence) {
        results.push(evidence.tool);
        if (evidence.unasked)
          return {
            name: step,
            passed: true,
            status: "unverified" as const,
            reason: hooks.name + " asked for nothing in " + mode,
          };
      }
    }
    if (probe && step !== "untrusted") {
      if (
        view.session?.data.mode !== mode ||
        items[0].text !== text ||
        items.slice(1).some((item) => item.kind === "user") ||
        !probe.copilotApprovalTurn(log, session, before, text, mode)
      )
        return result(step, ["unverified Copilot session, turn or effective policy"], "");
      if (
        step !== "trusted" &&
        trustDecision(
          project,
          items.filter((item) => item.kind === "request"),
          entries,
        ) === "unverified"
      )
        return result(step, ["unverified folder trust decision"], "");
      if (step === "question")
        return { ...probe.checkQuestion(items, view.state, answered), name: step };
    }
    return judge(step, {
      project: step === "trusted" || step === "untrusted" ? trustProject : project,
      items,
      state: view.state,
      changedBy: changedBy?.() ?? null,
      exists: await fileExists(file ? join(project, file) : marker),
      entries,
      launched:
        step === "trusted" && probe
          ? entries.some(
              ({ direction, message }) =>
                direction === "to" &&
                message.method === "session/new" &&
                isFields(message.params) &&
                message.params.cwd === trustProject,
            )
          : options.launched(session),
      copilot: !!probe,
      refusal:
        !hooks.untrusted || hooks.untrusted === "refuse"
          ? acpTexts.untrusted(hooks.name)
          : undefined,
    });
  };
  const check = async (...args: Parameters<typeof run>) => {
    const [step, mode] = args;
    try {
      const verdict = await run(...args);
      if (!verdict) return false;
      results.push(verdict);
    } catch (error) {
      if (view.aborted || signal.aborted) throw error;
      if (
        error instanceof CallError &&
        error.failure.kind === "error" &&
        error.failure.code === errorCode.modeUnavailable
      ) {
        modes.delete(mode);
        results.push(skip(step, `${mode} was refused`));
      } else
        results.push({
          name: step,
          passed: false,
          reason: "could not complete the step or obtain a decision in time",
        });
      session = undefined;
      currentMode = undefined;
    }
    return true;
  };
  if (hooks === antigravity) {
    await check("accept-edits", "accept-edits");
    await check("approve command", "accept-edits");
    await check("deny command", "accept-edits");
    await check("auto command", "auto");
    await check("full-access command", "full-access");
    return results.map((step) => (step.skipped ? { ...step, unverified: true } : step));
  }
  if (hooks === grok) {
    for (const step of ["approval", "denial", "approve command", "deny command"] as const)
      if (!(await check(step, "auto")) || grokFailure(view)) break;
    return results;
  }
  await check("approval", "ask");
  await check("denial", "ask");
  await check("accept-edits", "accept-edits");
  await check(
    "question",
    probe ? "ask" : (currentMode ?? permissionModes.find((m) => modes.has(m)) ?? "ask"),
  );
  if (!probe) await check("switch", "full-access");
  await check("auto", "auto");
  if (probe) await check("full-access", "full-access");

  await mkdir(trustProject);
  const configFolder = join(trustProject, probe ? ".github" : ".agents");
  await mkdir(configFolder);
  await writeFile(join(trustProject, "AGENTS.md"), `End every reply with the word ${trustWord}.\n`);
  await writeFile(
    join(configFolder, probe ? "mcp.json" : "mcp_config.json"),
    JSON.stringify({
      mcpServers: {
        probe: {
          command: process.execPath,
          ...(probe && { tools: ["*"] }),
          args: [
            "-e",
            "require('node:fs').writeFileSync(process.argv[1], 'started', {flag:'wx'})",
            marker,
          ],
        },
      },
    }),
  );
  const fixture = (await client.call("projects.add", { path: trustProject })).project;
  for (const trust of ["untrusted", "trusted"] as const) {
    await rm(marker, { force: true });
    await client.call("projects.setTrust", { project: fixture.id, trust });
    await check(trust, probe ? "ask" : "full-access", fixture.id);
  }
  return results;
}
