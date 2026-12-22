import { plainText } from "../apps/server/src/clean-text.ts";
import { modelOptions } from "../apps/server/src/acp-models.ts";
import { reportFailure } from "./check-failure.ts";
import { lstat } from "node:fs/promises";
import { userInfo } from "node:os";
import { join } from "node:path";
import { readLoginShellEnvironment, userShell } from "../apps/server/src/agent-environment.ts";
import { systemSessionClock } from "../apps/server/src/timeline.ts";
import { readId, readInitialize, type ModeTarget } from "../apps/server/src/acp-answers.ts";
import {
  SelectionEvidence,
  confirmsSelection,
  currentMode,
  permissionChoice,
} from "../apps/server/src/acp-modes.ts";
import { permissionKind } from "../apps/server/src/acp-requests.ts";
import { markedSecret } from "../apps/server/src/acp-forms.ts";
import {
  agentMode,
  copilot,
  copilotModeName,
  copilotPermission,
} from "../apps/server/src/copilot.ts";
import { acpTexts } from "../apps/server/src/acp-texts.ts";
import type { PermissionMode, SessionState, TimelineItem } from "../packages/protocol/src/index.ts";
import { modelIdSchema } from "../packages/protocol/src/index.ts";
import { judgement } from "./acp-conversation-check.ts";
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

export async function loginSettings(home: string, env: NodeJS.ProcessEnv) {
  const agent = await readLoginShellEnvironment({
    env,
    shell: userShell(env, () => userInfo().shell ?? undefined),
    folder: home,
    clock: systemSessionClock,
  }).catch((caught: unknown) => {
    reportFailure("Reading the login environment", caught);
    return undefined;
  });
  return copilotSettings(home, agent?.HOME === home ? agent.COPILOT_HOME : null);
}

export async function copilotSettings(home: string, override: string | null | undefined) {
  const directory = join(home, ".copilot");
  const stamps = new Map<string, Stamp>();
  for (const name of files) {
    if (override === null || (override && override !== directory)) {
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
    reply.seq <= request.rev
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
export function openingRefusal(
  log: readonly AcpLogged[],
  session: string,
  items: readonly TimelineItem[],
  mode?: PermissionMode,
) {
  let state: Fields = {};
  for (const entry of log) {
    if (entry.session !== session) continue;
    const { method, params, result } = entry.message;
    if (entry.direction === "to" && method === "session/prompt") return;
    if (entry.direction !== "from") continue;
    const body = fields(method === "session/update" ? fields(params).update : result);
    if ("modes" in body || "configOptions" in body) state = body;
  }
  const failed = items.findLast((item) => item.kind === "turn-end" && item.outcome === "failed");
  const fixed = [
    acpTexts.signedOutTurn,
    acpTexts.didNotAnswer,
    acpTexts.didNotStart,
    acpTexts.unreadableAnswer,
    acpTexts.protocolVersion,
    acpTexts.noResume,
    acpTexts.conversationGone,
  ];
  const reason =
    fixed
      .map((text) => text(copilot.name))
      .find((text) => failed?.kind === "turn-end" && failed.error === text) ??
    acpTexts.modeUnavailable(copilot.name);
  const options = Array.isArray(state.configOptions) ? state.configOptions : [];
  if (mode)
    return [
      `refused at opening: asked for ${mode}, reported ${copilotPermission(options)}. ${reason}`,
    ];
  if (reason === acpTexts.signedOutTurn(copilot.name)) return [reason];
  return [
    reason,
    "Mode: " + copilotModeName(currentMode(state)),
    "allow_all: " + copilotPermission(options),
    "sandbox: not reported",
  ];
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
    const previous = calls.get(key);
    const current: Fields = {
      ...previous,
      ...call,
      _meta: { ...fields(previous?._meta), ...fields(call._meta) },
    };
    const { ordinary, trust } = permissionKind(current, fields(current._meta), params);
    const input = fields(current.rawInput);
    const matches =
      ordinary &&
      !trust &&
      !markedSecret(params) &&
      !markedSecret(current) &&
      current.kind === "execute" &&
      input.command === command &&
      input.args === undefined;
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

export function sessionModels(log: readonly AcpLogged[]) {
  const sessions = new Set(
    log
      .filter((e) => e.direction === "to" && e.message.method === "session/prompt")
      .map((e) => e.session),
  );
  return [...sessions].flatMap((session, index) => {
    const { firstTurn } = copilotSession(log.filter((entry) => entry.session === session));
    const model = firstTurn?.model ?? "unknown";
    const lines = [
      `Session ${index + 1} model: ${model}${firstTurn?.ended ? "" : " (turn did not end)"}`,
    ];
    if (firstTurn?.measured && firstTurn.changed)
      lines.push(
        `Serving model unverified: the session changed model during the turn (from ${firstTurn.initial} to ${model})`,
      );
    return lines;
  });
}

const modeSelection = (method: unknown) =>
  method === "session/set_mode" || method === "session/set_config_option";

function copilotSession(entries: readonly AcpLogged[], mode: PermissionMode = "ask") {
  const policyChoice = (body: Fields) => permissionChoice(copilot, mode, body);
  let confirmation: ReturnType<typeof policyChoice>;
  let settings: Fields = {};
  let evidence = new SelectionEvidence();
  let waiting = false;
  const pending = new Map<unknown, Fields>();
  let sessionId: string | undefined;
  let target: ModeTarget | undefined;
  let resumed = false;
  let verified = false;
  let safe = true;
  let initialized = false;
  let prompted = false;
  let resumedPrompt = false;
  let background = false;
  let tier: string | undefined;
  let tierChanged = false;
  let tierMissing = false;
  function observeTier(body: Fields) {
    const choices = Array.isArray(body.configOptions)
      ? body.configOptions.filter(
          (option: unknown) => isFields(option) && option.id === "contextTier",
        )
      : [];
    if (!choices.length) {
      tierMissing = true;
      return;
    }
    const current = readId(fields(choices[0]).currentValue);
    tierChanged ||= choices.length !== 1 || !current || (tier !== undefined && tier !== current);
    tier ??= current;
  }
  let modelWrite: unknown;
  let model: string | undefined;
  let firstTurn:
    | {
        request: Fields | undefined;
        initial: string;
        model: string;
        ended: boolean;
        measured: boolean;
        changed: boolean;
      }
    | undefined;
  function observeModel(body: Fields) {
    const choices = Array.isArray(body.configOptions)
      ? body.configOptions.filter(
          (option: unknown) => isFields(option) && option.category === "model",
        )
      : [];
    const option = fields(choices[0]);
    if (choices.length || "models" in body)
      model = modelIdSchema.safeParse(
        choices.length === 1 && option.type === "select"
          ? option.currentValue
          : fields(body.models).currentModelId,
      ).data;
    if (firstTurn?.request && (model ?? "unknown") !== firstTurn.initial) firstTurn.changed = true;
  }
  let classification = "not reported";
  let capabilities = "not seen";
  for (const { direction, message } of entries) {
    const { method, id } = message;
    const params = fields(message.params);
    if (direction === "to") {
      if (method === "session/set_config_option" && params.configId === "contextTier")
        tierChanged = true;
      if (
        waiting &&
        method === undefined &&
        fields(fields(message.result).outcome).outcome === "selected"
      )
        safe = false;
      if (method === "session/set_config_option") {
        const state = modelOptions(settings, plainText);
        if (
          state &&
          (params.configId === state.modelId ||
            (state.levelId && params.configId === state.levelId))
        ) {
          safe &&= verified && params.sessionId === sessionId;
          modelWrite = id;
        }
      }
      if (modeSelection(method) && id !== modelWrite) {
        safe &&= !waiting;
        evidence = new SelectionEvidence();
        confirmation = undefined;
        waiting = true;
        verified = false;
        safe &&=
          rpcId(id) && ![...pending.values()].some((request) => modeSelection(request.method));
      }
      if (method === "session/prompt") {
        if (!firstTurn && sessionId && params.sessionId === sessionId) {
          const initial = model ?? "unknown";
          firstTurn = {
            request: message,
            initial,
            model: initial,
            ended: false,
            measured: false,
            changed: false,
          };
        }
        safe &&= verified && !!sessionId && params.sessionId === sessionId;
        if (resumed) resumedPrompt = true;
        else prompted = true;
      }
      if (method === "initialize") {
        model = undefined;
        pending.clear();
        initialized = false;
        target = undefined;
        verified = false;
        const meta = fields(fields(params.clientCapabilities)._meta);
        safe &&= fields(meta["github.com/copilot"]).interactive === true;
      }
      if (method !== undefined && rpcId(id)) {
        if (pending.size >= maxListed || pending.has(id)) safe = false;
        else pending.set(id, message);
      }
      continue;
    }
    if (method === "github.com/copilot/sessionEvent" && params.sessionId === sessionId)
      background ||= fields(params.event).type === "background_task.started";
    if (method === "session/update" && params.sessionId === sessionId) {
      const update = fields(params.update);
      const config = update.sessionUpdate === "config_option_update";
      const changingMode =
        waiting && (target?.type === "mode" || target?.configId !== copilot.permissionOption!.id);
      if (
        config ||
        ((!waiting || changingMode) && update.sessionUpdate === "current_mode_update")
      ) {
        if (config) {
          observeModel(update);
          observeTier(update);
          settings = update;
        }
        const choice = config
          ? policyChoice(update)
          : permissionChoice(copilot, mode, settings, readId(update.currentModeId) ?? "");
        if (waiting) {
          confirmation = choice;
          if (target) evidence.update(target, choice, copilot.permissionOption!.id);
          safe &&= !!target && !evidence.invalid;
          if (evidence.latest && ![...pending.values()].some((r) => modeSelection(r.method))) {
            verified = choice?.current === true;
            target = choice?.target;
            waiting = false;
          }
        } else if (!choice?.current) {
          safe &&= !!choice;
          verified = false;
          target = choice?.target;
        }
      } else if (
        update.sessionUpdate === "current_mode_update" &&
        update.currentModeId !== agentMode
      )
        safe = false;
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
    const succeeded = message.error === undefined && isFields(message.result);
    if (firstTurn?.request === request) {
      firstTurn.request = undefined;
      if (succeeded && body.stopReason === "end_turn") {
        firstTurn.ended = true;
        firstTurn.model = model ?? "unknown";
        firstTurn.measured = isFields(body.usage);
      }
    }
    if (request.method === "initialize") {
      const facts = readInitialize(body)?.facts;
      initialized = succeeded && body.protocolVersion === 1;
      if (facts) capabilities = JSON.stringify({ ...facts, sessionCapabilities: undefined });
    }
    const creating = request.method === "session/new";
    if (creating || request.method === "session/resume" || request.method === "session/load") {
      settings = body;
      const choice = policyChoice(body);
      const matching = creating
        ? sessionId === undefined && !!readId(body.sessionId)
        : !!sessionId &&
          fields(request.params).sessionId === sessionId &&
          (body.sessionId === undefined || body.sessionId === sessionId);
      if (initialized && matching && succeeded) {
        observeTier(body);
        observeModel(body);
      }
      waiting = false;
      target = initialized && matching && succeeded ? choice?.target : undefined;
      safe &&= !!target;
      initialized = false;
      if (creating) sessionId = readId(body.sessionId);
      resumed = !creating && !!target;
      verified = !!target && choice?.current === true;
    } else if (modelWrite !== undefined && id === modelWrite) {
      modelWrite = undefined;
      settings = body;
      observeTier(body);
      observeModel(body);
      safe &&= succeeded && verified && policyChoice(body)?.current === true;
    } else if (modeSelection(request.method)) {
      const params = fields(request.params);
      if (succeeded && params.sessionId === sessionId) observeModel(body);
      const reply = "configOptions" in body || "modes" in body ? policyChoice(body) : confirmation;
      safe &&=
        succeeded &&
        params.sessionId === sessionId &&
        (request.method === "session/set_mode"
          ? target?.type === "mode" && params.modeId === target.modeId
          : target?.type === "config" &&
            params.configId === target.configId &&
            params.value === target.value);
      if (!("configOptions" in body || "modes" in body) && !evidence.latest) continue;
      if (succeeded && params.sessionId === sessionId && "configOptions" in body) {
        settings = body;
        observeTier(body);
      }
      safe &&= evidence.reply(confirmsSelection(target, reply, copilot.permissionOption!.id));
      verified = reply?.current === true;
      target = reply?.target;
      waiting = false;
    }
  }
  return {
    sessionId,
    firstTurn,
    tierCheck: judgement(
      "unchanged context tier",
      tierChanged
        ? false
        : !tier
          ? "unsupported"
          : tierMissing || !resumedPrompt || !prompted || !safe || !verified
            ? "unverified"
            : true,
    ),
    verified: safe && verified,
    prompted,
    resumedPrompt,
    capabilities,
    classification,
    background,
  };
}

export function copilotApprovalTurn(
  log: readonly AcpLogged[],
  session: string,
  before: number,
  text: string,
  mode: PermissionMode = "ask",
) {
  const { sessionId, verified } = copilotSession(
    log.filter((entry) => entry.session === session),
    mode,
  );
  if (!sessionId || !verified) return false;
  const turn = log.slice(before).filter((entry) => entry.session === session);
  const prompts = turn.filter(
    ({ direction, message }) => direction === "to" && message.method === "session/prompt",
  );
  if (prompts.length !== 1) return false;
  const prompt = prompts[0];
  const params = fields(prompt.message.params);
  if (
    !rpcId(prompt.message.id) ||
    params.sessionId !== sessionId ||
    !Array.isArray(params.prompt) ||
    params.prompt.length !== 1 ||
    fields(params.prompt[0]).type !== "text" ||
    fields(params.prompt[0]).text !== text
  )
    return false;
  const answers = turn
    .slice(turn.indexOf(prompt) + 1)
    .filter(
      ({ direction, message }) =>
        direction === "from" && message.method === undefined && message.id === prompt.message.id,
    );
  return (
    answers.length === 1 &&
    answers[0].message.error === undefined &&
    fields(answers[0].message.result).stopReason === "end_turn"
  );
}

export function copilotReport(
  log: readonly AcpLogged[],
  session: string,
  additionalSessions: readonly string[] = [],
) {
  const entries = log.filter((e) => e.session === session);
  const {
    sessionId,
    verified,
    prompted,
    resumedPrompt,
    capabilities,
    classification,
    background,
    tierCheck,
  } = copilotSession(entries);
  const handshake = readHandshake(entries);
  const checks: CheckResult[] = [
    result(
      "Agent mode and policy",
      verified && prompted && resumedPrompt ? [] : ["unverified opening, resume or policy"],
      "Agent and allow_all off on the new and resumed session",
    ),
    result(
      "command permission",
      sessionId && commandAllowed(entries, session, sessionId)
        ? []
        : ["no matching one-off grant and completion, pre-authorisation is inconclusive"],
      "matched allow_once to the completed command",
    ),
    tierCheck,
  ];
  const notes = [
    `Protocol version: ${handshake.protocolVersion ?? "not seen"}`,
    `Capabilities: ${capabilities}`,
    `Explicit client classification: ${classification}`,
    `Background work: ${background ? "observed" : "not observed"}`,
    ...approvalNotes(
      log.filter((e) => e.session === session || additionalSessions.includes(e.session)),
      copilot,
    ),
  ]
    .slice(0, maxListed)
    .map((note) => cut(note, maxTextLength));
  return { checks, notes };
}
