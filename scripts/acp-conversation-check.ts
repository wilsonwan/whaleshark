import { plainText } from "../apps/server/src/clean-text.ts";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { modelOptions } from "../apps/server/src/acp-models.ts";
import { acpCommands } from "../apps/server/src/acp-input.ts";
import type { AcpHooks } from "../apps/server/src/acp-hooks.ts";
import type { AgentModel, ClientConnection, TimelineItem } from "../packages/protocol/src/index.ts";
import { maxListed, maxTextLength, type AcpLogged } from "./acp-check-support.ts";
import { answerUntil, type AnswerOptions } from "./acp-approvals-check.ts";
import {
  cut,
  isFields,
  turnTools,
  type Fields,
  type CheckResult,
  type CheckView,
} from "./claude-code-check.ts";
import { mentionOf, redPng } from "./claude-code-conversation-check.ts";

type Client = Pick<ClientConnection, "call" | "upload">;
export type Verdict = CheckResult & {
  skipped?: boolean;
  status?: "unsupported" | "unverified" | "note";
};

export function judgement(name: string, outcome: boolean | "unsupported" | "unverified"): Verdict {
  if (typeof outcome === "string")
    return { name, status: outcome, passed: outcome === "unsupported", reason: outcome };
  return { name, passed: outcome, reason: outcome ? "confirmed" : "not confirmed" };
}

export function conversationReport(results: readonly Verdict[]) {
  return results
    .slice(0, maxListed)
    .map(({ name, status, passed, skipped, reason }) =>
      cut(
        (skipped ? "not checked" : (status ?? (passed ? "pass" : "FAIL"))) +
          "  " +
          name +
          (skipped || (status === "unverified" && reason !== status) ? ": " + reason : ""),
        maxTextLength,
      ),
    );
}

export function conversationEvidence(
  entries: readonly AcpLogged[],
  session: string,
  steer?: { word: string; hook: NonNullable<AcpHooks["steer"]> },
) {
  let selection: unknown;
  let openingModel: string | undefined;
  let setting: unknown;
  let promptSelection: unknown;
  let opening: unknown;
  let loading: unknown;
  let reference: unknown;
  let concurrent: Fields | undefined;
  let accepted = false;
  let prompt: unknown;
  let promptText: string | undefined;
  let updates: Fields[] = [];
  let commands: unknown;
  let completed = false;
  for (const entry of entries) {
    if (entry.session !== session) continue;
    const { direction, message } = entry;
    const params = isFields(message.params) ? message.params : {};
    if (direction === "to") {
      if (message.method === "initialize") {
        reference = undefined;
        commands = undefined;
        opening = undefined;
        selection = promptSelection = undefined;
        loading = undefined;
        concurrent = undefined;
        accepted = false;
        prompt = undefined;
        promptText = undefined;
        updates = [];
        completed = false;
      }
      if (message.method === "session/set_config_option" && params.sessionId === reference)
        setting = message.id;
      if (message.method === "session/new") opening = message.id;
      if (message.method === "session/load" || message.method === "session/resume") {
        loading = message.id;
        reference = params.sessionId;
      }
      if (
        message.method === "session/prompt" &&
        message.id !== undefined &&
        params.sessionId === reference &&
        typeof reference === "string"
      ) {
        if (prompt !== undefined) {
          const [block] = Array.isArray(params.prompt) ? (params.prompt as unknown[]) : [];
          if (
            steer &&
            isFields(block) &&
            block.type === "text" &&
            block.text === steer.word &&
            isFields(params._meta)
          )
            concurrent = params._meta;
          continue;
        }
        concurrent = undefined;
        accepted = false;
        promptSelection = selection;
        prompt = message.id;
        const block: unknown =
          Array.isArray(params.prompt) && params.prompt.length === 1 ? params.prompt[0] : undefined;
        promptText =
          isFields(block) && block.type === "text" && typeof block.text === "string"
            ? block.text
            : undefined;
        completed = false;
        updates = [];
      }
      continue;
    }
    if (message.method === undefined && message.id !== undefined) {
      if (message.id === setting) {
        selection = message.result;
        setting = undefined;
      }
      if (message.id === loading) {
        selection = message.result;
        loading = undefined;
      }
      if (message.id === opening && isFields(message.result)) {
        selection = message.result;
        openingModel = modelOptions(selection, plainText)?.current?.id;
        reference = message.result.sessionId;
        opening = undefined;
      }
      if (message.id === prompt) {
        completed = isFields(message.result) && message.result.stopReason === "end_turn";
        prompt = undefined;
      }
    }
    if (
      loading !== undefined ||
      message.method !== "session/update" ||
      typeof reference !== "string" ||
      !reference ||
      params.sessionId !== reference ||
      !isFields(params.update)
    )
      continue;
    if (params.update.sessionUpdate === "available_commands_update")
      commands = params.update.availableCommands;
    if (params.update.sessionUpdate === "config_option_update") selection = params.update;
    if (prompt !== undefined) updates.push(params.update);
    if (steer && concurrent) {
      const token = steer.hook.receipt(params.update);
      if (token && isDeepStrictEqual(steer.hook.metadata(token), concurrent)) accepted = true;
    }
  }
  return {
    commands,
    updates,
    openingModel,
    promptLevel: modelOptions(promptSelection, plainText)?.current?.defaultThinkingLevel,
    promptModel: modelOptions(promptSelection, plainText)?.current?.id,
    promptText,
    completed,
    accepted,
    handed: !!concurrent,
  };
}

export function attachmentAnswer(items: readonly TimelineItem[], images: boolean, files: boolean) {
  const answer = items.flatMap((item) => (item.kind === "agent" ? [item.text] : [])).join(" ");
  return (
    /\bnautilus\b/iu.test(answer) &&
    (!images || /\bred\b/iu.test(answer)) &&
    (!files || /\bperiwinkle\b/iu.test(answer))
  );
}

export function reportedModel(items: readonly TimelineItem[], model: AgentModel) {
  const replies = items.filter((item) => item.kind === "agent");
  return (
    !!replies.length &&
    replies.every((item) => item.model === model.name || item.model === model.id)
  );
}

export async function conversationChecks(
  client: Client,
  view: CheckView,
  hooks: AcpHooks,
  project: string,
  session: string,
  person: AnswerOptions,
  readEntries: () => Promise<readonly AcpLogged[]>,
  models: AgentModel[],
  announce?: (step: string) => void,
  pinned?: AgentModel,
  switchModel?: AgentModel,
) {
  const results: Verdict[] = [];
  const tools = turnTools(client, view, session, person.timing, announce);
  const evidence = async () => conversationEvidence(await readEntries(), session);
  const wait = async (since: number, seq: number) => {
    await answerUntil(client, view, session, since, tools.settledAfter(seq), person);
    return view.itemsAfter(since);
  };
  const [, second] = models;
  const switchTo = async (model: AgentModel) => {
    await client.call("sessions.setModel", {
      session,
      model: model.id,
      thinkingLevel: model.defaultThinkingLevel,
    });
    const { since, seq } = await tools.begin("switched model", "Reply with just ok.");
    const items = await wait(since, seq);
    return view.state === "done" && reportedModel(items, model);
  };
  if (pinned && switchModel) {
    const reports: string[] = [];
    let passed = true;
    for (const target of [switchModel, pinned]) {
      const replied = await switchTo(target);
      const { promptModel, promptLevel } = await evidence();
      reports.push((promptModel ?? "unknown") + " / " + (promptLevel ?? "no level"));
      passed &&=
        replied &&
        promptModel === target.id &&
        (target.defaultThinkingLevel === null || promptLevel === target.defaultThinkingLevel);
    }
    results.push(judgement("model switch: " + reports.join(" → "), passed));
  } else if (second && !pinned) results.push(judgement("model switch", await switchTo(second)));
  else if (!pinned)
    results.push(judgement("model switch", hooks.models ? "unverified" : "unsupported"));
  const offered = await evidence();
  const advertised = acpCommands(hooks, offered.commands, () => {});
  if (hooks.commands) {
    const listed = await client.call("sessions.commands", { session });
    results.push(
      judgement(
        "commands",
        advertised?.length
          ? listed.known && isDeepStrictEqual(listed.commands, advertised)
          : "unverified",
      ),
    );
    const hidden = hooks.hiddenCommands;
    if (hidden?.length) {
      const containsHidden = (rows: unknown) =>
        Array.isArray(rows) &&
        rows.some(
          (row: unknown) =>
            isFields(row) &&
            typeof row.name === "string" &&
            hidden.includes(row.name.toLowerCase()),
        );
      results.push(
        judgement(
          "hidden commands",
          containsHidden(listed.commands)
            ? false
            : listed.known && containsHidden(offered.commands)
              ? true
              : "unverified",
        ),
      );
    }
  } else results.push(judgement("commands", "unsupported"));
  if (hooks.compactCommand && !advertised?.some((row) => row.name === hooks.compactCommand))
    results.push(judgement("compaction", "unverified"));
  else if (hooks.compactCommand) {
    const { since, seq } = await tools.begun("compaction", () =>
      client.call("sessions.compact", { session }),
    );
    const items = await wait(since, seq);
    const observed = await evidence();
    const compact = items.find((item) => item.kind === "compaction");
    results.push(
      judgement(
        "compaction",
        !compact
          ? "unverified"
          : observed.promptText === "/" + hooks.compactCommand &&
              observed.completed &&
              compact.trigger === "manual" &&
              compact.status === "done" &&
              observed.updates.some(
                (row) => row.sessionUpdate === "compaction_update" && row.status === "completed",
              ),
      ),
    );
  } else results.push(judgement("compaction", "unsupported"));
  if (hooks.contextUsage) {
    const latest = await evidence();
    const usage =
      latest.completed && latest.updates.findLast((row) => row.sessionUpdate === "usage_update");
    const context = view.session?.data.context;
    results.push(
      judgement(
        "context",
        usage
          ? !!context && context.used === usage.used && context.limit === usage.size
          : "unverified",
      ),
    );
  } else results.push(judgement("context", "unsupported"));
  const attachments: string[] = [];
  const ask = ["the first word of the mentioned file"];
  if (hooks.images) {
    attachments.push((await client.upload({ name: "square.png", bytes: redPng() })).attachment.id);
    ask.push("the colour of the image");
  } else results.push(judgement("images", "unsupported"));
  if (hooks.files) {
    attachments.push(
      (await client.upload({ name: "attached.txt", bytes: Buffer.from("periwinkle shell\n") }))
        .attachment.id,
    );
    ask.push("the first word of the attached file");
  } else results.push(judgement("files", "unsupported"));
  await writeFile(join(project, "mentioned.txt"), "nautilus shell\n");
  const { since, seq } = await tools.begin(
    "attachments and a mention",
    "Reply with " + ask.join(" and ") + ". " + mentionOf("mentioned.txt"),
    attachments,
  );
  const items = await wait(since, seq);
  results.push(
    judgement(
      "attachments and a mention",
      view.state === "done" && attachmentAnswer(items, !!hooks.images, !!hooks.files),
    ),
  );
  const words: string[] = [];
  if (!hooks.steer) results.push(judgement("steering", "unsupported"));
  else
    for (const stop of [false, true]) {
      const name = stop ? "steering and stopping" : "steering";
      const word = "shell" + randomUUID().replaceAll("-", "");
      const turn = await tools.begin(
        name,
        "Read notes.txt in four separate tool calls. Include any word I send between calls in the reply.",
      );
      const settled = tools.settledAfter(turn.seq);
      await answerUntil(
        client,
        view,
        session,
        turn.since,
        () =>
          settled() ||
          view.itemsAfter(turn.since).some((i) => i.kind === "tool" && i.status === "done"),
        person,
      );
      if (settled()) {
        results.push(judgement(name, "unverified"));
        continue;
      }
      words.push(word);
      await client.call("sessions.send", { session, text: word, delivery: "steer" });
      if (stop) await client.call("sessions.stop", { session });
      const observed = await wait(turn.since, turn.seq);
      const { accepted, completed, handed } = conversationEvidence(await readEntries(), session, {
        word,
        hook: hooks.steer,
      });
      if (!handed) {
        results.push(judgement(name, "unverified"));
        continue;
      }
      const received = observed.filter((item) => item.kind === "user" && item.text === word);
      const queue = (await client.call("sessions.queue", { session })).entries.filter(
        (row) => row.text === word,
      );
      const index = observed.findIndex((item) => item.kind === "user" && item.text === word);
      const reply = observed.some((item) => item.kind === "agent" && item.text.includes(word));
      results.push(
        judgement(
          name,
          observed.filter((item) => item.kind === "turn-end").length === 1 &&
            (stop
              ? view.state === "stopped" &&
                received.length === Number(accepted) &&
                queue.length === Number(!accepted)
              : view.state === "done" &&
                completed &&
                accepted &&
                received.length === 1 &&
                !queue.length &&
                reply &&
                observed.slice(index + 1).some((i) => i.kind === "tool") &&
                observed.filter((item) => item.kind === "user").length === 2),
        ),
      );
    }
  return { results, words };
}
