import { randomUUID } from "node:crypto";
import {
  maxItemBytes,
  maxRequestIdLength,
  maxOptionLabelLength,
  maxOptions,
  maxQuestions,
  type Answer,
  type ApprovalSubject,
  type QuestionAnswer,
  type RequestDetails,
} from "@whaleshark/protocol";
import type { AdapterOpenOptions } from "./adapter.ts";
import { fitsText, maxCleanedLength, type TextCleaner } from "./clean-text.ts";
import { wordsOf } from "./command-words.ts";
import type { FolderOffer } from "./folder-approvals.ts";
import { jsonBytes } from "./item-size.ts";
import { fields, OpenCodeError, type OpenCodeHttp } from "./opencode-http.ts";
import type { OpenCodeTurn, ShellCall } from "./opencode-mapping.ts";
import { toolResult, type Fields } from "./opencode-tools.ts";
import {
  type AnswerLimits,
  maxOpenRequests,
  selectionLimits,
  selectionPrompt,
} from "./requests.ts";
import { sessionChoice, unchanged, type SessionApprovals } from "./session-approval.ts";

export const maxTurnRequests = 1000;

type Field = AnswerLimits & {
  key: string;
  list: boolean;
  options: { label: string; value: string }[];
};
type Pending = { key: string; path: string } & (
  | {
      kind: "permission";
      source?: Fields;
      remember?: () => void;
      folder?: FolderOffer;
      delivered?: (folder: FolderOffer, confirmed: () => boolean) => void;
    }
  | { kind: "form"; fields: Field[] }
);

function display(value: unknown, clean: TextCleaner) {
  return typeof value === "string" ? clean.line(value, maxCleanedLength) : "";
}

function exact(value: unknown, max?: number): value is string {
  return typeof value === "string" && fitsText(value, max);
}

function fit(details: RequestDetails, clean: TextCleaner) {
  const content = clean.fit({
    kind: "request",
    request: "x".repeat(maxRequestIdLength),
    outcome: "open",
    details,
  });
  if (content.kind === "request") return content.details;
}

export function formDetails(
  form: Fields,
  record: { kind: "form"; key: string; path: string },
  clean: TextCleaner,
) {
  if (!Array.isArray(form.fields) || !form.fields.length || form.fields.length > maxQuestions)
    return;
  const questions = [];
  const retained: Field[] = [];
  for (const field of form.fields) {
    if (
      !fields(field) ||
      !exact(field.key) ||
      !field.key ||
      field.key.includes("[hidden]") ||
      retained.some((f) => f.key === field.key) ||
      field.hidden ||
      field.when !== undefined ||
      (field.type !== "string" && field.type !== "multiselect")
    )
      return;
    const list = field.type === "multiselect";
    const choices = field.options === undefined && !list ? [] : field.options;
    if (!Array.isArray(choices) || choices.length > maxOptions) return;
    const available = choices.length + Number(field.custom === true);
    const limits = list ? selectionLimits(available, field.minItems, field.maxItems) : {};
    if (!limits) return;
    const { minItems, maxItems } = limits;
    const options = [];
    const values: Field["options"] = [];
    for (const option of choices) {
      if (
        !fields(option) ||
        typeof option.label !== "string" ||
        !exact(option.value) ||
        option.value.includes("[hidden]")
      )
        return;
      const label = clean.whole(option.label);
      if (
        !exact(label, maxOptionLabelLength) ||
        !label.trim() ||
        /\p{Cc}/u.test(label) ||
        values.some((v) => v.label === label)
      )
        return;
      values.push({ label, value: option.value });
      options.push({ label, description: display(option.description, clean) || null });
    }
    const title = display(field.title, clean);
    const text = display(field.description, clean) || title || display(field.key, clean);
    const multiple = list && maxItems !== 1 && available > 1;
    const prompt = multiple ? selectionPrompt(available, minItems, maxItems) : "";
    const written = !options.length || field.custom === true;
    const count = prompt && written ? " A written answer counts as one." : "";
    questions.push({
      text: prompt ? `${prompt}${count} ${text}` : text,
      header: title && title !== text ? title : null,
      options,
      multiple,
      ...(prompt && { minItems, maxItems }),
      written,
    });
    retained.push({ key: field.key, list, minItems, maxItems, options: values });
  }
  if (jsonBytes({ ...record, fields: retained }) > maxItemBytes) return;
  const details = fit({ kind: "question", questions }, clean);
  if (details) return { details, fields: retained };
}

export function formAnswer(mapping: Field[], answers: QuestionAnswer[]) {
  if (mapping.length !== answers.length) return;
  const pairs: [string, string | string[]][] = [];
  for (const [index, field] of mapping.entries()) {
    const answer = answers[index];
    const values: string[] = [];
    for (const label of answer.chosen) {
      const option = field.options.find((o) => o.label === label);
      if (!option) return;
      values.push(option.value);
    }
    if (answer.written !== null) values.push(answer.written);
    if (!field.list && values.length !== 1) return;
    if (field.minItems !== undefined && values.length < field.minItems) return;
    if (field.maxItems !== undefined && values.length > field.maxItems) return;
    pairs.push([field.key, field.list ? values : values[0]]);
  }
  return Object.fromEntries(pairs);
}

const partOnly = "This may show only a part of the command";
const folderNamed = "Runs in the folder named on this card";

const isShown = (command: unknown): command is string =>
  exact(command) &&
  !!command.trim() &&
  !command.includes("[hidden]") &&
  !/[^\P{Cc}\n]/u.test(command);

function folderWords(input: Fields) {
  const folder = input.workdir ?? input.cwd;
  if (folder === undefined) return;
  const plain = typeof folder === "string" && /^[^\p{C}\s"]+$/u.test(folder);
  return `Runs in the folder ${plain ? folder : JSON.stringify(folder)}`;
}

/** `resources` can leave out parts of the command, so the call itself has to be the same. */
function shellRule(data: Fields, { input, live }: ShellCall, clean: TextCleaner) {
  const { command } = input;
  const resources = data.resources as string[];
  if (!live || !isShown(command) || resources.length !== 1 || resources[0] !== command) return;
  if (Object.keys(input).some((key) => !["command", "timeout", "description"].includes(key)))
    return;
  if (!unchanged(command, clean)) return;
  const { metadata } = data;
  if (
    metadata != null &&
    (!fields(metadata) ||
      (metadata.command !== undefined && metadata.command !== command) ||
      Object.keys(metadata).some((key) => key !== "command" && key !== "description"))
  )
    return;
  const name = wordsOf(command)?.[0];
  if (!name || name.quoted || !/^[A-Za-z0-9_][A-Za-z0-9_.+-]*$/u.test(name.text)) return;
  const list = name.text === "ls";
  const choice = list
    ? sessionChoice("Allow ls * for this session", "ls *", clean)
    : sessionChoice(`Allow exactly ${command} for this session`, `Exactly ${command}`, clean);
  if (choice)
    return {
      key: list ? "ls *" : command,
      choice,
      words: list ? "ls * (one ls command with ordinary arguments)" : choice.words,
      rule: { kind: "command" as const, command: list ? "ls" : command, ordinaryArguments: list },
    };
}

export function approval(
  data: Fields,
  clean: TextCleaner,
  log: (line: string) => void,
  call?: ShellCall,
) {
  return permission(data, clean, log, true, call)?.details;
}

function permission(
  data: Fields,
  clean: TextCleaner,
  log: (line: string) => void,
  mayRemember: boolean,
  call?: ShellCall,
) {
  const action = display(data.action, clean) || display(data.tool, clean) || "Run a tool";
  const { resources, metadata } = data;
  if (
    !Array.isArray(resources) ||
    !resources.length ||
    !resources.every((r: unknown): r is string => exact(r) && !!r.trim() && !r.includes("[hidden]"))
  )
    return;
  let subject: ApprovalSubject | undefined;
  let more: string | undefined;
  let where: string | undefined;
  let rule: ReturnType<typeof shellRule>;
  if (action === "shell" || action === "bash") {
    if (resources.some((r) => /[^\P{Cc}\n]/u.test(r))) return;
    where = call && folderWords(call.input);
    if (where) more = folderNamed;
    let command = resources.join("\n");
    if (call && isShown(call.input.command)) {
      command = call.input.command;
      if (mayRemember) rule = shellRule(data, call, clean);
    } else more = where ? `${partOnly}. ${folderNamed}` : partOnly;
    if (!exact(command)) return;
    subject = { kind: "command", command };
  } else if (fields(metadata) && Array.isArray(metadata.files) && metadata.files.length) {
    const edit = toolResult({ kind: "edit", changes: [], changesOmitted: 0 }, "", metadata, log);
    if (edit.kind !== "edit" || edit.changes.some((c) => !exact(c.path) || /\p{Cc}/u.test(c.path)))
      return;
    const paths = new Set(edit.changes.map((c) => c.path));
    if (resources.every((r) => paths.has(r))) subject = edit;
  }
  if (!subject) {
    const input = JSON.stringify({ action, resources, metadata });
    if (!exact(input)) return;
    subject = { kind: "tool", name: action, input };
  }
  const reason = [
    where,
    rule?.key === "ls *" && "ls * covers ls with any ordinary arguments.",
    display(data.message, clean),
  ]
    .filter(Boolean)
    .join("\n");
  const details = fit(
    {
      kind: "approval",
      title: action,
      reason: reason || null,
      subject,
      choices: [
        { id: "once", label: "Allow once", allows: true, reach: "once" },
        ...(rule ? [rule.choice] : []),
        { id: "reject", label: "Deny", allows: false },
      ],
    },
    clean,
  );
  if (
    details?.kind !== "approval" ||
    (details.subject.kind === "edit" && details.subject.changesOmitted)
  )
    return;
  return { details, rule, more };
}

export class OpenCodeRequests {
  #seen = new Set<string>();
  #deliveries = new Set<Promise<void>>();
  #confirming = new Map<string, () => void>();
  #folderAnswers = new Set<string>();

  #recovery = 0;
  #open = new Map<string, Pending>();
  #sink: Pick<AdapterOpenOptions, "log" | "report" | "drop" | "clean" | "offerFolder">;
  #http: OpenCodeHttp;
  #mapping: OpenCodeTurn;
  #failed: (error: unknown) => void;
  #approvals: () => SessionApprovals | undefined;

  constructor(
    sink: AdapterOpenOptions,
    http: OpenCodeHttp,
    mapping: OpenCodeTurn,
    failed: (error: unknown) => void,
    approvals: () => SessionApprovals | undefined,
  ) {
    this.#sink = sink;
    this.#http = http;
    this.#mapping = mapping;
    this.#failed = failed;
    this.#approvals = approvals;
  }

  get grantingFolder() {
    return this.#folderAnswers.size > 0;
  }

  async recover(session: string, active: () => boolean) {
    const generation = ++this.#recovery;
    const previous = new Set(this.#open.keys());
    const [permissions, forms] = await Promise.all(
      ["permission", "form"].map((kind) => this.#http.get(`/session/${session}/${kind}`)),
    );
    if (!active() || generation !== this.#recovery) return;
    if (
      !fields(permissions) ||
      !Array.isArray(permissions.data) ||
      !fields(forms) ||
      !Array.isArray(forms.data)
    )
      throw new OpenCodeError("Whaleshark could not recover OpenCode's requests.");
    const lists = [
      ["permission", permissions.data, "permission.asked"],
      ["form", forms.data, "form.created"],
    ] as const;
    for (const [kind, items] of lists) {
      for (const item of items) {
        if (fields(item) && item.sessionID === session && typeof item.id === "string")
          previous.delete(kind + "/" + item.id);
      }
    }
    for (const token of previous) this.#withdraw(token, false);
    for (const [, items, type] of lists) {
      for (const item of items) {
        if (!active()) return;
        if (fields(item) && item.sessionID === session)
          this.event(type, item, session, false, true);
      }
    }
  }

  #withdraw(token: string, denied: boolean) {
    const pending = this.#open.get(token);
    if (!pending) return;
    this.#open.delete(token);
    if (pending.kind === "permission" && denied) this.#mapping.declined(pending.source);
    this.#sink.report({ type: "request-withdrawn", key: pending.key });
  }

  event(type: string, data: Fields, session: string, stopping: boolean, recovered = false) {
    const kind = type.startsWith("permission.") ? "permission" : "form";
    const id = type === "permission.replied" ? data.requestID : data.id;
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,1024}$/.test(id)) {
      this.#sink.drop("an invalid OpenCode request");
      return this.#failed(new OpenCodeError("OpenCode sent an invalid request."));
    }
    const token = kind + "/" + id;
    if (type !== "permission.asked" && type !== "form.created") {
      if (data.reply !== "once") {
        this.#confirming.delete(token);
        this.#folderAnswers.delete(token);
      }
      if (!this.#seen.has(token) && this.#seen.size < maxTurnRequests) this.#seen.add(token);
      return this.#withdraw(token, data.reply === "reject");
    }
    if (this.#seen.has(token)) return;
    if (this.#seen.size >= maxTurnRequests || this.#open.size >= maxOpenRequests) {
      this.#sink.drop("too many OpenCode requests");
      return this.#failed(new OpenCodeError("OpenCode sent too many requests."));
    }
    this.#seen.add(token);
    const key = randomUUID();
    const path = `/session/${session}/${token}`;
    let details: RequestDetails | undefined;
    let folderEligible: (() => boolean) | undefined;
    let answerLimits: AnswerLimits[] | undefined;
    let more: string | undefined;
    if (kind === "form") {
      const form = formDetails(data, { kind, key, path }, this.#sink.clean);
      if (!form && !stopping) this.#notice();
      details = form?.details;
      answerLimits = form?.fields.map(({ list, minItems, maxItems }) =>
        list ? { minItems, maxItems } : { maxItems: 1 },
      );
      this.#open.set(token, { kind, key, path, fields: form?.fields ?? [] });
    } else {
      const approvals = this.#approvals();
      let rule;
      const source =
        fields(data.source) &&
        typeof data.source.id === "string" &&
        data.source.id.length <= 1024 &&
        (data.source.messageID === undefined ||
          (typeof data.source.messageID === "string" && data.source.messageID.length <= 1024))
          ? { id: data.source.id, messageID: data.source.messageID }
          : undefined;
      const live = this.#mapping.shellCall(source);
      try {
        const asked = permission(
          data,
          this.#sink.clean,
          this.#sink.log,
          !!approvals && !recovered,
          live,
        );
        details = asked?.details;
        rule = asked?.rule;
        more = asked?.more;
      } catch {
        this.#sink.drop("a malformed OpenCode approval");
      }
      const remember = rule && approvals?.onSuccess(rule.key);
      const turn = approvals?.folderTurn();
      let folder: FolderOffer | undefined;
      if (
        !stopping &&
        turn &&
        rule &&
        details?.kind === "approval" &&
        details.subject.kind === "command"
      ) {
        const command = details.subject.command;
        folder = this.#sink.offerFolder?.(
          rule,
          details,
          () =>
            turn.current() &&
            this.#approvals() === approvals &&
            unchanged(command, this.#sink.clean),
        );
        if (folder) {
          details.folderChoice = folder.choice;
          const { valid } = folder;
          folderEligible = () =>
            this.#open.has(token) && valid() && this.#mapping.shellCall(source) === live;
        }
      }
      this.#open.set(token, {
        kind,
        key,
        path,
        source,
        remember,
        folder,
        delivered: turn?.delivered,
      });
      if (!stopping && rule && approvals?.allows(rule.key, folder))
        return this.#reply(token, { kind: "approval", choice: "once" });
    }
    if (!details || stopping) return this.#reply(token);
    this.#sink.report({
      type: "request",
      key,
      details,
      ...(folderEligible && { folderEligible }),
      ...(answerLimits && { answerLimits }),
      ...(more && { more }),
    });
  }

  #notice() {
    const text = "OpenCode asked a question Whaleshark cannot show.";
    this.#sink.log(text);
    this.#sink.report({ type: "item-added", key: randomUUID(), content: { kind: "notice", text } });
  }

  answer(key: string, answer: Answer) {
    for (const [token, pending] of this.#open)
      if (pending.key === key) return this.#reply(token, answer);
  }

  async release() {
    for (const token of this.#open.keys()) {
      while (this.#deliveries.size >= maxOpenRequests / 2) await Promise.race(this.#deliveries);
      this.#reply(token);
    }
    await Promise.all(this.#deliveries);
  }

  #reply(token: string, answer?: Answer) {
    const pending = this.#open.get(token);
    if (!pending) return;
    this.#open.delete(token);
    let body;
    if (pending.kind === "permission") {
      const choice = answer?.kind === "approval" ? answer.choice : undefined;
      if (choice === "allow-session" && pending.remember)
        this.#confirming.set(token, pending.remember);
      const { folder, delivered } = pending;
      if (choice === "allow-folder" && folder?.valid() && delivered) {
        this.#folderAnswers.add(token);
        this.#confirming.set(token, () => delivered(folder, () => this.#folderAnswers.has(token)));
      }
      const decision = choice === "once" || this.#confirming.has(token) ? "once" : "reject";
      if (decision === "reject") this.#mapping.declined(pending.source);
      body = { decision };
    } else if (answer?.kind === "question" && answer.answers) {
      const value = formAnswer(pending.fields, answer.answers);
      if (value) body = { answer: value };
      else this.#notice();
    }
    const delivery = this.#http
      .empty(pending.path + (body ? "/reply" : ""), body)
      .then(() => this.#confirming.get(token)?.())
      .catch(this.#failed)
      .finally(() => {
        this.#confirming.delete(token);
        this.#deliveries.delete(delivery);
      });
    this.#deliveries.add(delivery);
  }
}
