import { isAbsolute, resolve } from "node:path";
import type {
  Options,
  PermissionMode as ClaudeCodeMode,
  PermissionResult,
  PermissionUpdate,
  SettingSource,
} from "@anthropic-ai/claude-agent-sdk";
import {
  maxChoiceLabelLength,
  maxOptionDescriptionLength,
  maxOptions,
  maxQuestionHeaderLength,
  maxQuestions,
  maxQuestionTextLength,
  maxRequestReasonLength,
  maxRequestTitleLength,
  maxToolNameLength,
  sessionRulesOnCard,
  sessionRulesPrefix,
  type Answer,
  type DiffLine,
  type FileChange,
  type Hunk,
  type PermissionMode,
  type RequestDetails,
} from "@whaleshark/protocol";
import type { ModeSwitch } from "./adapter.ts";
import { maxContentBytes } from "./item-size.ts";
import { fitsText, type TextCleaner } from "./clean-text.ts";
import { unchanged } from "./session-approval.ts";

export type Approval = Extract<RequestDetails, { kind: "approval" }>;
export type Questions = Extract<RequestDetails, { kind: "question" }>;

export const claudeCodeModes: Record<PermissionMode, ClaudeCodeMode> = {
  ask: "default",
  "accept-edits": "acceptEdits",
  auto: "auto",
  "full-access": "bypassPermissions",
};

export function settingSourcesFor(trusted: boolean): SettingSource[] {
  return trusted ? ["user", "project", "local"] : ["user"];
}

/**
 * It always allows `bypassPermissions`, because a later switch to it is refused otherwise, and
 * it always sends calls to the host that auto mode's own check could not run, which is inert in
 * the other modes.
 */
export function permissionOptions(
  mode: PermissionMode,
  trusted: boolean,
): Pick<
  Options,
  | "permissionMode"
  | "allowDangerouslySkipPermissions"
  | "permissionPrompts"
  | "askWhenAutoModeCannotCheck"
  | "settingSources"
> {
  return {
    permissionMode: claudeCodeModes[mode],
    allowDangerouslySkipPermissions: true,
    permissionPrompts: "host",
    askWhenAutoModeCannotCheck: true,
    settingSources: settingSourcesFor(trusted),
  };
}

export const allowOnceId = "allow-once";
export const allowSessionId = "allow-session";
export const denyId = "deny";
export const allowOnceLabel = "Allow once";
export const allowSessionLabel = "Allow for this session";
export const denyLabel = "Deny";

export const deniedMessage = "The user denied this action.";
export const insteadMessage = (words: string) =>
  `The user denied this action and said what to do instead: ${words}`;
export const dismissedMessage = "The user dismissed the questions and did not answer them.";
export const subagentReason = "From a subagent.";
export const uncheckedReason = "Auto mode could not check this action.";

const defaultTitle = "Use a tool";
const titles = new Map([
  ["Bash", "Run a command"],
  ["Edit", "Edit a file"],
  ["MultiEdit", "Edit a file"],
  ["Write", "Write a file"],
  ["NotebookEdit", "Edit a notebook"],
]);
const questionTool = "AskUserQuestion";
const unnamedTool = "(unnamed tool)";

const maxSuggestions = 32;

/**
 * Claude Code applies a `setMode` update it is given, so the session's mode would change behind
 * the server's back: every type but that one is listed, and a type the SDK adds later is
 * dropped.
 */
const handedBackTypes: ReadonlySet<string> = new Set([
  "addRules",
  "replaceRules",
  "removeRules",
  "addDirectories",
  "removeDirectories",
]);
const maxSwitchTextLength = 500;

type Fields = Readonly<Record<string, unknown>>;

export interface CallOptions {
  title?: string | undefined;
  description?: string | undefined;
  decisionReason?: string | undefined;
  suggestions?: readonly PermissionUpdate[] | undefined;
  suppressAlwaysAllowRule?: boolean | undefined;
  autoModeUnchecked?: boolean | undefined;
  agentID?: string | undefined;
}

export interface CallFiles {
  folder: string;
  oldText?: string | undefined;
  exists(path: string): boolean;
}

export type PendingCall =
  | {
      kind: "approval";
      input: Fields;
      suggestions: PermissionUpdate[] | undefined;
    }
  | {
      kind: "question";
      input: Fields;
      questions: { text: string; labels: Map<string, string> }[];
    };

export interface Described {
  details: Approval | Questions;
  call: PendingCall;
  /** What the call does beyond its details. */
  more?: string;
  replacesFile?: true;
}

function isObject(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function filled(value: unknown): value is string {
  return typeof value === "string" && /\S/u.test(value);
}

export function describeCall(
  toolName: string,
  input: Record<string, unknown>,
  options: CallOptions,
  files: CallFiles,
  clean: TextCleaner,
): Described | { denial: string; details?: never } {
  const fields = isObject(input) ? input : {};
  const questions = toolName === questionTool ? readQuestions(fields) : undefined;
  if (questions !== undefined) {
    if (new Set(questions.map((q) => q.text)).size !== questions.length) {
      return {
        denial:
          "Answers are keyed by question text. Please rephrase repeated questions so each is unique.",
      };
    }
    return describeQuestions(fields, questions, clean);
  }
  const session = sessionRules(options, clean);
  const name = toolName === "" ? unnamedTool : toolName;
  const choices: Approval["choices"] = [
    { id: allowOnceId, label: allowOnceLabel, allows: true, reach: "once" },
  ];
  if (session) {
    choices.push({
      id: allowSessionId,
      label: allowSessionLabel,
      allows: true,
      reach: "session",
      words: session.words,
    });
  }
  choices.push({ id: denyId, label: denyLabel, allows: false });
  const details: Approval = {
    kind: "approval",
    title: clean.cut(
      filled(options.title) ? options.title : (titles.get(name) ?? defaultTitle),
      maxRequestTitleLength,
    ),
    reason: session?.reason ?? reasonOf(options, clean),
    subject: subjectOf(name, fields, files, clean),
    choices,
  };
  const replacesFile =
    name === "Write" &&
    details.subject.kind === "edit" &&
    details.subject.changes[0]?.change === "modified";
  const fitted = fit(
    details,
    clean,
    replacesFile ? maxContentBytes - requestFieldsBytes : undefined,
  );
  if (replacesFile && fitted.subject.kind === "edit") {
    const change = fitted.subject.changes[0];
    if (change?.linesOmitted) fitted.subject = editSubject(change.path, "modified", []);
  }
  return {
    ...(replacesFile && { replacesFile: true as const }),
    details: fitted,
    call: { kind: "approval", input: fields, suggestions: session?.suggestions },
    ...(fields.dangerouslyDisableSandbox === true && { more: "Runs outside the sandbox" }),
  };
}

function offeredSuggestions(options: CallOptions): PermissionUpdate[] | undefined {
  const { suggestions } = options;
  if (
    !Array.isArray(suggestions) ||
    options.suppressAlwaysAllowRule === true ||
    options.autoModeUnchecked === true
  ) {
    return undefined;
  }
  const kept = suggestions.filter(
    (update) => isObject(update) && handedBackTypes.has(String(update.type)),
  );
  return kept.length === 0 ? undefined : kept.slice(0, maxSuggestions);
}

function rulePart(value: unknown, clean: TextCleaner) {
  if (!filled(value) || /\p{Cc}/u.test(value) || !unchanged(value, clean)) return;
  return /[\s(),·"\\]/u.test(value) ? JSON.stringify(value) : value;
}

function sessionRules(options: CallOptions, clean: TextCleaner) {
  const suggestions = offeredSuggestions(options);
  if (!suggestions) return;
  const parts: string[] = [];
  for (const update of suggestions) {
    if (update.type === "setMode") return;
    if (update.type === "addDirectories" || update.type === "removeDirectories") {
      const verb = update.type === "addDirectories" ? "Add" : "Remove";
      if (!Array.isArray(update.directories) || !update.directories.length) return;
      for (const folder of update.directories) {
        const path = rulePart(folder, clean);
        if (!path) return;
        parts.push(`${verb} folder ${path}`);
      }
      continue;
    }
    if (!Array.isArray(update.rules) || !update.rules.length) return;
    const names: string[] = [];
    for (const rule of update.rules) {
      const name = rulePart(rule?.toolName, clean);
      if (!name) return;
      if (rule.ruleContent === undefined) names.push(name);
      else {
        const content = rulePart(rule.ruleContent, clean);
        if (!content) return;
        names.push(`${name}(${content})`);
      }
    }
    const rules = names.join(", ");
    if (update.type === "addRules" && update.behavior === "allow") parts.push(rules);
    else if (update.type === "replaceRules")
      parts.push(`Replace ${update.behavior} rules with ${rules}`);
    else
      parts.push(
        `${update.type === "addRules" ? "Add" : "Remove"} ${update.behavior} rules for ${rules}`,
      );
  }
  const words = parts.join(" · ");
  if (/\p{Cc}/u.test(words) || !unchanged(words, clean)) return;
  if (fitsText(words, maxChoiceLabelLength)) return { suggestions, words };
  const reason = [sessionRulesPrefix + words, reasonOf(options, clean)].filter(Boolean).join("\n");
  if (fitsText(reason, maxRequestReasonLength))
    return { suggestions, words: sessionRulesOnCard, reason };
}

function reasonOf(options: CallOptions, clean: TextCleaner): string | null {
  const rest = [options.description, options.decisionReason].filter(filled).join("\n\n");
  const parts = [
    isSubagent(options) ? subagentReason : "",
    options.autoModeUnchecked === true ? uncheckedReason : "",
    rest,
  ].filter((part) => part !== "");
  return parts.length === 0 ? null : clean.cut(parts.join(" "), maxRequestReasonLength);
}

function isSubagent(options: CallOptions): boolean {
  return typeof options.agentID === "string" && options.agentID !== "";
}

function subjectOf(
  name: string,
  input: Fields,
  files: CallFiles,
  clean: TextCleaner,
): Approval["subject"] {
  switch (name) {
    case "Bash":
      return { kind: "command", command: text(input.command) };
    case "Edit":
      return editSubject(text(input.file_path), "modified", [
        replacement(input.old_string, input.new_string),
      ]);
    case "MultiEdit": {
      const edits = Array.isArray(input.edits) ? (input.edits as unknown[]) : [];
      return editSubject(
        text(input.file_path),
        "modified",
        edits.map((edit) =>
          isObject(edit) ? replacement(edit.old_string, edit.new_string) : replacement("", ""),
        ),
      );
    }
    case "Write": {
      const path = text(input.file_path);
      const created = path === "" || !files.exists(resolvePath(files.folder, path));
      if (created) return editSubject(path, "added", [replacement("", input.content)]);
      if (files.oldText === undefined) return editSubject(path, "modified", []);
      const hunk = replacement(files.oldText, input.content);
      const complete = hunk.lines.every((line) => fitsText(clean.whole(line.text)));
      return editSubject(path, "modified", complete ? [hunk] : []);
    }
    default:
      return { kind: "tool", name: clean.cut(name, maxToolNameLength), input: jsonOf(input) };
  }
}

function resolvePath(folder: string, path: string): string {
  return isAbsolute(path) ? path : resolve(folder, path);
}

function replacement(oldText: unknown, newText: unknown): Hunk {
  return {
    oldStart: 0,
    newStart: 0,
    lines: [...diffLines("removed", text(oldText)), ...diffLines("added", text(newText))],
  };
}

function editSubject(
  path: string,
  change: FileChange["change"],
  hunks: Hunk[],
): Extract<Approval["subject"], { kind: "edit" }> {
  return {
    kind: "edit",
    changes: [{ change, path, binary: false, hunks, linesOmitted: 0 }],
    changesOmitted: 0,
  };
}

export function diffLines(kind: DiffLine["kind"], value: string): DiffLine[] {
  if (value === "") return [];
  const lines = value.split("\n");
  if (value.endsWith("\n")) lines.pop();
  return lines.map((line) => ({ kind, text: line }));
}

function jsonOf(input: Fields): string | null {
  try {
    return JSON.stringify(input);
  } catch {
    return null;
  }
}

interface ReadQuestion {
  text: string;
  header: string;
  options: { label: string; description: string }[];
  multiple: boolean;
}

function readQuestions(input: Fields): ReadQuestion[] | undefined {
  const list = input.questions;
  if (!Array.isArray(list) || list.length === 0 || list.length > maxQuestions) return undefined;
  const read: ReadQuestion[] = [];
  for (const question of list as unknown[]) {
    if (!isObject(question) || typeof question.question !== "string" || question.question === "") {
      return undefined;
    }
    const options = question.options;
    if (!Array.isArray(options) || options.length > maxOptions) return undefined;
    const readOptions: ReadQuestion["options"] = [];
    for (const option of options as unknown[]) {
      if (!isObject(option) || typeof option.label !== "string" || option.label === "") {
        return undefined;
      }
      readOptions.push({ label: option.label, description: text(option.description) });
    }
    read.push({
      text: question.question,
      header: text(question.header),
      options: readOptions,
      multiple: question.multiSelect === true,
    });
  }
  return read;
}

function describeQuestions(input: Fields, read: ReadQuestion[], clean: TextCleaner): Described {
  const questions: Extract<PendingCall, { kind: "question" }>["questions"] = [];
  const shown: Questions["questions"] = [];
  for (const question of read) {
    const labels = new Map<string, string>();
    const options = question.options.map((option) => {
      const label = clean.optionLabel(option.label, labels);
      labels.set(label, option.label);
      return {
        label,
        description:
          option.description === ""
            ? null
            : clean.cut(option.description, maxOptionDescriptionLength),
      };
    });
    questions.push({ text: question.text, labels });
    shown.push({
      text: clean.cut(question.text, maxQuestionTextLength),
      header: question.header === "" ? null : clean.cut(question.header, maxQuestionHeaderLength),
      options,
      multiple: question.multiple,
      written: true,
    });
  }
  return {
    details: fit({ kind: "question", questions: shown }, clean),
    call: { kind: "question", input, questions },
  };
}

/** Room for the request id and question the server adds before storing a replacement. */
const requestFieldsBytes = 1024;

function fit<D extends Approval | Questions>(details: D, clean: TextCleaner, budget?: number): D {
  const content = clean.fit(
    { kind: "request", request: "request", details, outcome: "open" },
    budget,
  );
  return content.kind === "request" && content.details.kind === details.kind
    ? (content.details as D)
    : details;
}

const deny = (message: string): { result: PermissionResult; refused: boolean } => ({
  result: { behavior: "deny", message },
  refused: true,
});

/**
 * What a person's answer tells Claude Code, and whether it refuses the call. It never throws: an
 * answer that does not fit the call, which the server does not hand on, denies it.
 */
export function resultOf(
  call: PendingCall,
  answer: Answer,
): { result: PermissionResult; refused: boolean } {
  try {
    return call.kind === "approval" ? approvalResult(call, answer) : questionResult(call, answer);
  } catch {
    return deny(deniedMessage);
  }
}

function approvalResult(
  call: Extract<PendingCall, { kind: "approval" }>,
  answer: Answer,
): { result: PermissionResult; refused: boolean } {
  if (answer.kind !== "approval") return deny(deniedMessage);
  if (answer.choice === allowOnceId) {
    return { result: { behavior: "allow", updatedInput: { ...call.input } }, refused: false };
  }
  if (answer.choice === allowSessionId && call.suggestions !== undefined) {
    return {
      result: {
        behavior: "allow",
        updatedInput: { ...call.input },
        updatedPermissions: call.suggestions.map((update): PermissionUpdate => ({
          ...update,
          destination: "session",
        })),
      },
      refused: false,
    };
  }
  return deny(answer.instead === undefined ? deniedMessage : insteadMessage(answer.instead));
}

function questionResult(
  call: Extract<PendingCall, { kind: "question" }>,
  answer: Answer,
): { result: PermissionResult; refused: boolean } {
  if (answer.kind !== "question") return deny(dismissedMessage);
  if (answer.answers === null) return deny(dismissedMessage);
  if (answer.answers.length !== call.questions.length) return deny(dismissedMessage);
  const answers: [string, string][] = [];
  for (const [index, question] of call.questions.entries()) {
    const given = answer.answers[index];
    if (given === undefined) return deny(dismissedMessage);
    const parts: string[] = [];
    for (const shown of given.chosen) {
      const label = question.labels.get(shown);
      if (label === undefined) return deny(dismissedMessage);
      parts.push(label);
    }
    if (given.written !== null) parts.push(given.written);
    if (parts.length === 0) return deny(dismissedMessage);
    answers.push([question.text, parts.join(", ")]);
  }
  return {
    result: {
      behavior: "allow",
      updatedInput: { ...call.input, answers: Object.fromEntries(answers) },
    },
    refused: false,
  };
}

/** The mode Claude Code names, with the SDK's `manual` read as `default`. */
function reportedName(reported: unknown): string | undefined {
  if (typeof reported !== "string" || reported === "") return undefined;
  return reported === "manual" ? "default" : reported;
}

export function modeMismatch(
  mode: PermissionMode,
  reported: unknown,
  clean: TextCleaner,
  expected: ClaudeCodeMode = claudeCodeModes[mode],
): string | undefined {
  const name = reportedName(reported);
  if (name === expected) return undefined;
  const instead =
    name === undefined
      ? "it did not say which mode it started in"
      : `it started in its mode "${clean.cut(name, 64)}" instead`;
  return `Claude Code would not run in the mode ${mode}: ${instead}.`;
}

export type SwitchResult =
  | { ok: true; response: { mode?: string | undefined } | undefined }
  | { ok: false; error: unknown };

/**
 * The SDK marks the error it rejects a control request with when Claude Code answered it with an
 * error response, as `errorClass`. Its own failures, such as a closed query or a failed write, carry
 * no such mark.
 */
function answeredByClaudeCode(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { errorClass?: unknown }).errorClass === "control_request_failed"
  );
}

/**
 * Turns what `setPermissionMode` gave into the adapter's result. Only an error answer from Claude
 * Code is a refusal. `alive` is whether Claude Code's process still lives, which only changes the
 * text of a failure.
 */
export function switchOutcome(
  asked: PermissionMode,
  result: SwitchResult,
  alive: boolean,
  clean: TextCleaner,
): ModeSwitch {
  if (!result.ok) return switchFailure(`the mode ${asked}`, result.error, alive, clean);
  const named = reportedName(result.response?.mode);
  if (named === undefined || named === claudeCodeModes[asked]) return { outcome: "switched" };
  return {
    outcome: "refused",
    text: `Claude Code would not switch to the mode ${asked}: it runs in its mode "${clean.cut(named, 64)}".`,
  };
}

/**
 * A switch the SDK rejected, to `target` such as "the mode ask": `refused` with Claude Code's text
 * when Claude Code answered with an error, else `failed`.
 */
export function switchFailure(
  target: string,
  error: unknown,
  alive: boolean,
  clean: TextCleaner,
): ModeSwitch {
  const reason = error instanceof Error ? error.message : String(error);
  if (answeredByClaudeCode(error)) {
    return {
      outcome: "refused",
      text: filled(reason)
        ? clean.cut(reason, maxSwitchTextLength)
        : `Claude Code would not switch to ${target}.`,
    };
  }
  if (!alive) {
    return { outcome: "failed", text: `Claude Code ended before it could switch to ${target}.` };
  }
  return {
    outcome: "failed",
    text: filled(reason)
      ? `Claude Code could not switch to ${target}: "${clean.cut(reason, maxSwitchTextLength)}".`
      : `Claude Code could not switch to ${target}.`,
  };
}
