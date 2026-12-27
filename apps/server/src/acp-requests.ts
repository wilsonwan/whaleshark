import type {
  CreateElicitationResponse,
  RequestPermissionResponse,
} from "@agentclientprotocol/sdk";
import {
  approvalSchema,
  maxChoiceLabelLength,
  maxChoices,
  maxItemBytes,
  maxRequestIdLength,
  maxRequestTitleLength,
  type Answer,
  type ChoiceReach,
  type RequestDetails,
} from "@whaleshark/protocol";
import type { AdapterEvent } from "./adapter.ts";
import type { TextCleaner } from "./clean-text.ts";
import { readId } from "./acp-answers.ts";
import { formOf, formResponse, markedSecret, sensitive, type Field } from "./acp-forms.ts";
import { AcpMapping, toolId } from "./acp-mapping.ts";
import type { RpcId } from "./acp-stream.ts";
import { acpTexts, markedText } from "./acp-texts.ts";
import { isObject, type Fields } from "./acp-updates.ts";
import { jsonBytes } from "./item-size.ts";
import { maxOpenRequests } from "./requests.ts";

const cancelled = { outcome: { outcome: "cancelled" } } as const;
const decline = { action: "decline" } as const;
const cancel = { action: "cancel" } as const;
const selected = (optionId: string) => ({ outcome: { outcome: "selected", optionId } }) as const;
const ordinaryKinds = new Set(["execute", "edit", "read", "delete", "move", "search", "fetch"]);
const trustName = (value: unknown) =>
  typeof value === "string" &&
  /^(?:trust(?:workspace|folder|project|directory)?|(?:workspace|folder|project|directory)trust)$/iu.test(
    value.replace(/[ _-]/gu, ""),
  );

export function permissionKind(
  call: { kind?: unknown; name?: unknown; title?: unknown },
  meta: Fields,
  params: Fields,
) {
  const requestMeta = isObject(params._meta) ? params._meta : {};
  const kinds = [meta.kind, meta.type, requestMeta.kind, requestMeta.type].filter(
    (value) => value !== undefined,
  );
  const ordinary =
    typeof call.kind === "string" &&
    ordinaryKinds.has(call.kind) &&
    kinds.every((value) => value === call.kind);
  const trust =
    [call.name, ...kinds].some(trustName) ||
    (!ordinary &&
      /^trust (?:this |the )?(?:folder|workspace|project|directory)\??$/iu.test(
        typeof call.title === "string" ? call.title.trim() : "",
      ));
  return { ordinary, trust };
}

const kinds = new Set(["allow_once", "reject_once", "allow_always", "reject_always"]);

function usable(options: unknown[]) {
  const uses = new Map<string, number>();
  for (const option of options) {
    const id = isObject(option) && readId(option.optionId);
    if (id) uses.set(id, (uses.get(id) ?? 0) + 1);
  }
  return options.flatMap((option) => {
    if (!isObject(option)) return [];
    const { kind, name, optionId } = option;
    if (
      typeof kind !== "string" ||
      !kinds.has(kind) ||
      typeof name !== "string" ||
      typeof optionId !== "string" ||
      uses.get(optionId) !== 1
    )
      return [];
    return [
      { optionId, name, kind, allows: kind.startsWith("allow"), always: kind.endsWith("always") },
    ];
  });
}

const remembered = " (the agent will remember this)";
const plainWords = {
  allow:
    /^(?:(?:yes|ok|okay|allow|approve|accept)(?: once)?|once|yes, (?:allow|approve|accept)(?: once)?)?[.!]?$/iu,
  allowAlways: /^(?:always|always (?:allow|approve|accept)|(?:allow|approve|accept) always)$/iu,
  deny: /^(?:(?:no|deny|reject|decline)(?: once)?|no, (?:deny|reject|decline))?[.!]?$/iu,
  denyAlways: /^(?:never|always (?:deny|reject|decline)|(?:deny|reject|decline) always)$/iu,
};

/** The words of a button. The agent's own stand on it when they say more than yes or no. */
function buttonWords(name: string, allows: boolean, always: boolean) {
  const effect = allows ? "Allow" : "Deny";
  const plain =
    plainWords[allows ? "allow" : "deny"].test(name) ||
    (always && plainWords[allows ? "allowAlways" : "denyAlways"].test(name));
  if (!plain) return { short: `${effect} — ${name}`, long: `${effect} — ${name}`, words: name };
  const short = allows && !always ? "Allow once" : effect;
  return { short, long: name ? `${short} — ${name}` : short };
}

const onlyThisSession =
  /^(?:(?:always )?allow )?(?:for|in|during) (?:this|the current|the rest of (?:this|the)) session$/iu;

/** An agent has one kind of option for all that lasts, and only its words say how long. */
function reachOf({ always, words = "" }: { always: boolean; words?: string }): ChoiceReach {
  if (!always) return "once";
  return onlyThisSession.test(words) ? "session" : "always";
}

function choicesOf(options: ReturnType<typeof usable>, clean: TextCleaner) {
  const first = (allows: boolean) =>
    options.find((o) => o.allows === allows && !o.always) ??
    options.find((o) => o.allows === allows);
  const allow = first(true);
  const deny = first(false);
  if (!allow || !deny) return;
  const kept = new Set([allow, deny]);
  for (const option of options) {
    if (kept.size === maxChoices) break;
    if (!option.always) kept.add(option);
  }
  for (const option of options) {
    if (kept.size === maxChoices) break;
    if (option.always && option.allows) kept.add(option);
  }
  const rank = (option: (typeof options)[number]) => {
    if (option === allow) return 0;
    if (!option.allows) return 3;
    return option.always ? 2 : 1;
  };
  const offered = options
    .filter((option) => kept.has(option))
    .sort((a, b) => rank(a) - rank(b))
    .map((option) => {
      const words = markedText(clean.whole(option.name)).trim();
      return { ...option, ...buttonWords(words, option.allows, option.always) };
    });
  const labels = new Set<string>();
  const choices = offered.map((option, index) => {
    const warning = option.always ? remembered : "";
    const alone = offered.every((other) => other === option || other.short !== option.short);
    const words = alone ? option.short : option.long;
    let label = "";
    for (let n = 1; ; n++) {
      const suffix = (n === 1 ? "" : ` (${n})`) + warning;
      label = clean.cut(words, maxChoiceLabelLength - suffix.length) + suffix;
      if (!labels.has(label)) break;
    }
    labels.add(label);
    return {
      id: String(index),
      label,
      allows: option.allows,
      ...(option.allows && { reach: reachOf(option) }),
      ...(option.allows &&
        option.words !== undefined && { words: clean.cut(option.words, maxChoiceLabelLength) }),
    };
  });
  return { choices, ids: offered.map((option) => option.optionId) };
}

type Pending = { key: string } & (
  | {
      kind: "approval";
      ids: string[];
      allows: boolean[];
      tool: string;
      version: number;
      childSession?: string;
      trust: boolean;
      opening: boolean;
      decision?: number;
      resolve: (reply: RequestPermissionResponse) => void;
    }
  | {
      kind: "question";
      fields: Field[];
      resolve: (reply: CreateElicitationResponse) => void;
    }
);

interface Sink {
  clean: TextCleaner;
  name: string;
  report(event: AdapterEvent): void;
  log(line: string): void;
  overflow(): void;
  onceOnly?: boolean;
  verifyDenials?: boolean;
  verified(opening: boolean): boolean;
  preAllowed?(call: Fields): boolean;
}

export class AcpRequests {
  readonly #pending = new Map<RpcId, Pending>();
  readonly #children = new Set<string>();
  readonly #sink: Sink;
  readonly #clean: TextCleaner;
  readonly #mapping: AcpMapping;
  #next = 0;

  constructor(sink: Sink, mapping: AcpMapping) {
    this.#sink = sink;
    this.#clean = sink.clean;
    this.#mapping = mapping;
  }

  child(id: unknown) {
    const child = readId(id);
    if (this.#children.size < 64 && child) this.#children.add(child);
  }

  hasChild(id: string) {
    return this.#children.has(id);
  }

  #unshown() {
    const text = acpTexts.unshown(this.#sink.name);
    this.#sink.log(text);
    this.#mapping.notice(text);
  }

  permission(id: RpcId, params: Fields, child: boolean, opening: boolean, advance: boolean) {
    const { toolCall, options } = params;
    if (!isObject(toolCall) || !toolId(toolCall.toolCallId) || !Array.isArray(options))
      return cancelled;
    const tool = toolCall.toolCallId;
    const merged = this.#mapping.permission(toolCall, child, params.sessionId);
    if (!merged) return cancelled;
    const { call, subject, meta } = merged;
    const { ordinary, trust } = permissionKind(
      this.#sink.onceOnly ? { kind: call.kind, name: call.name } : call,
      meta,
      params,
    );
    if (opening && (!trust || (call.kind !== null && call.kind !== "other"))) return cancelled;
    const eligible = usable(options).filter((option) => !this.#sink.onceOnly || !option.always);
    const deny = eligible.find((option) => option.kind === "reject_once");
    const refuse = () => {
      if (!deny) return cancelled;
      if (!child && !trust) this.#mapping.deny(tool);
      return selected(deny.optionId);
    };
    if (
      markedSecret(params) ||
      markedSecret(meta) ||
      markedSecret(toolCall) ||
      (!ordinary && [call.name, call.title, call.input.json].some(sensitive))
    )
      return refuse();
    if (!subject) {
      this.#unshown();
      return refuse();
    }
    if (
      !advance &&
      !child &&
      !opening &&
      ordinary &&
      !trust &&
      merged.unchanged &&
      ![call.title, call.name, call.input.json].some(sensitive) &&
      this.#sink.preAllowed?.(toolCall)
    ) {
      const once = eligible.filter((option) => option.kind === "allow_once");
      if (once.length === 1 && this.#mapping.notePermission(tool, toolCall) !== undefined)
        return selected(once[0]!.optionId);
    }
    if (advance && ordinary && !trust) {
      const allow = eligible.find((option) => option.kind === "allow_once");
      if (allow) return selected(allow.optionId);
      this.#sink.log("asked for a permission with no allow-once option");
      this.#mapping.notice(acpTexts.permissionNotGranted(this.#sink.name));
      if (!child && deny) this.#mapping.notePermission(tool, toolCall);
      return refuse();
    }
    const choices = choicesOf(eligible, this.#clean);
    const title = this.#clean.cut(
      markedText(this.#clean.whole(call.title)) || "Run a tool",
      maxRequestTitleLength,
    );
    const parsed = approvalSchema.safeParse({
      kind: "approval",
      title,
      subject,
      reason: child ? "From a subagent." : null,
      choices: choices?.choices,
    });
    if (!parsed.success || !choices) {
      this.#unshown();
      return refuse();
    }
    const childSession = child ? readId(params.sessionId) : undefined;
    const version = this.#mapping.notePermission(tool, toolCall, childSession, trust);
    if (version === undefined) {
      this.#unshown();
      return refuse();
    }
    return new Promise<RequestPermissionResponse>((resolve) => {
      this.#hold(
        id,
        {
          key: this.#key(),
          kind: "approval",
          tool,
          version,
          childSession,
          trust,
          opening,
          ids: choices.ids,
          allows: choices.choices.map((choice) => choice.allows),
          resolve,
        },
        parsed.data,
        () => resolve(refuse()),
      );
    });
  }

  question(id: RpcId, params: Fields) {
    const form = formOf(params, this.#clean);
    if (!form) {
      this.#unshown();
      return decline;
    }
    return new Promise<CreateElicitationResponse>((resolve) => {
      this.#hold(
        id,
        { key: this.#key(), kind: "question", fields: form.fields, resolve },
        form.details,
        () => resolve(decline),
      );
    });
  }

  #key() {
    return `acp/request/${++this.#next}`;
  }

  #hold(id: RpcId, pending: Pending, details: RequestDetails, refuse: () => void) {
    if (this.#pending.size >= maxOpenRequests || jsonBytes({ id, pending }) > maxItemBytes) {
      this.#cancel(pending);
      this.#sink.overflow();
      return;
    }
    const content = this.#clean.fit({
      kind: "request",
      request: "x".repeat(maxRequestIdLength),
      outcome: "open",
      details,
    });
    if (
      content.kind !== "request" ||
      (content.details.kind === "approval" &&
        content.details.subject.kind === "edit" &&
        content.details.subject.changesOmitted)
    ) {
      refuse();
      this.#unshown();
      return;
    }
    this.#pending.set(id, pending);
    this.#sink.report({
      type: "request",
      key: pending.key,
      details: content.details,
      ...(pending.kind === "question" && {
        personOnly: true,
        answerLimits: pending.fields.map(({ type, minItems, maxItems }) => ({
          numeric: type === "number",
          minItems,
          maxItems,
        })),
      }),
    });
  }

  answer(key: string, answer: Answer) {
    for (const [id, pending] of this.#pending) {
      if (pending.key !== key) continue;
      if (pending.kind === "approval" && answer.kind === "approval") {
        if (pending.decision !== undefined) return;
        const index = Number(answer.choice);
        const option = pending.ids[index];
        if (!option || String(index) !== answer.choice) return;
        const allows = pending.allows[index];
        if (!this.#mapping.current(pending.tool, pending.version, pending.childSession)) {
          this.#pending.delete(id);
          this.#cancel(pending);
          return;
        }
        if (!allows && !pending.trust && !pending.childSession) this.#mapping.deny(pending.tool);
        if ((allows || this.#sink.verifyDenials) && !this.#sink.verified(pending.opening)) {
          pending.decision = index;
          return;
        }
        pending.resolve(selected(option));
      } else if (pending.kind === "question" && answer.kind === "question") {
        const response = formResponse(pending.fields, answer.answers);
        if (!response) return;
        pending.resolve(response);
      } else return;
      this.#pending.delete(id);
      return;
    }
  }

  verified() {
    for (const [id, pending] of this.#pending) {
      if (pending.kind === "approval" && pending.decision !== undefined) {
        this.#pending.delete(id);
        if (this.#mapping.current(pending.tool, pending.version, pending.childSession))
          pending.resolve(selected(pending.ids[pending.decision]!));
        else this.#cancel(pending);
      }
    }
  }

  #cancel(pending: Pending) {
    if (pending.kind === "approval") pending.resolve(cancelled);
    else pending.resolve(cancel);
  }

  withdraw(id: RpcId) {
    const pending = this.#pending.get(id);
    if (!pending) return;
    this.#pending.delete(id);
    this.#cancel(pending);
    this.#sink.report({ type: "request-withdrawn", key: pending.key });
  }

  end() {
    this.#children.clear();
    for (const pending of this.#pending.values()) this.#cancel(pending);
    this.#pending.clear();
  }
}
