import {
  maxRequestTitleLength,
  plainCommandWords,
  withThreadTitles,
  type ApprovalSubject,
  type FileChange,
  type RequestDetails,
} from "@whaleshark/protocol";
import { commandSentence } from "./command-words.ts";
import { toolFields } from "./files-only.ts";
import { cutString } from "./item-size.ts";
import { ownToolName } from "./own-tools.ts";
import { pushTarget } from "./push-target.ts";

type Approval = Extract<RequestDetails, { kind: "approval" }>;

/** What an adapter knows of a request beyond what it shows. */
export interface RequestContext {
  /** The folder a command runs in, when the agent names it. */
  folder?: string;
  replacesFile?: true;
  /** What a yes allows beyond the subject, such as the network. The question then claims nothing. */
  more?: string;
  /** A no also ends the turn, as the agent offers no other. */
  denyStops?: true;
}

const maxName = 80;
const maxOwnWords = 150;

/** Whether a text shows all that is in it, on one line. */
const isPlain = (text: string, max: number) =>
  text.trim() === text &&
  text !== "" &&
  text.length <= max &&
  !/[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?! )\p{Zs}/u.test(text);

function fileName(path: string): string | undefined {
  const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
  return isPlain(name, maxName) ? name : undefined;
}

const editVerbs = { added: "Make", modified: "Edit", deleted: "Delete", renamed: "Rename" };

function editWords({
  changes,
  changesOmitted,
}: {
  changes: readonly FileChange[];
  changesOmitted: number;
}): string {
  const count = new Set(changes.map(({ path }) => path)).size + changesOmitted;
  const [first] = changes;
  const kinds = new Set(changes.map(({ change }) => change));
  const verb = kinds.size === 1 && first && !changesOmitted ? editVerbs[first.change] : "Edit";
  if (count !== 1 || !first) return `${verb} ${count.toLocaleString("en-GB")} files?`;
  const name = fileName(first.path);
  if (first.change !== "renamed" || !first.oldPath) return `${verb} ${name ?? "this file"}?`;
  const oldName = fileName(first.oldPath);
  if (!name || !oldName) return "Rename this file?";
  return name === oldName ? `Move ${name}?` : `Rename ${oldName} to ${name}?`;
}

function inputField(input: string | null, key: string): string | undefined {
  const value = toolFields(input)[key];
  return typeof value === "string" ? value : undefined;
}

function hostOf(url: string | undefined): string | undefined {
  if (!url || !URL.canParse(url)) return undefined;
  const { hostname } = new URL(url);
  return isPlain(hostname, maxName) ? hostname : undefined;
}

const knownTools: Record<string, (input: string | null) => string> = {
  Read: (input) => `Read ${fileName(inputField(input, "file_path") ?? "") ?? "this file"}?`,
  WebFetch: (input) => `Open a page of ${hostOf(inputField(input, "url")) ?? "a website"}?`,
  WebSearch: () => "Search the web?",
  permissions: () => "Give the agent more permissions?",
  writeStdin: () => "Send input to a terminal?",
  apply_patch: () => "Edit files?",
};

function toolWords(name: string, input: string | null): string {
  if (Object.hasOwn(knownTools, name)) return knownTools[name]!(input);
  const [, server, tool] = /^mcp__(.+?)__(.+)$/su.exec(name) ?? [];
  const shown = server && tool ? `${tool} from ${server}` : name;
  return isPlain(shown, maxName) ? `Use ${shown}?` : "Use this tool?";
}

function subjectWords(subject: ApprovalSubject, title: string, folder?: string): string {
  switch (subject.kind) {
    case "command":
      return (
        commandSentence(subject.command, (remote) => folder && pushTarget(folder, remote)) ??
        plainCommandWords
      );
    case "edit":
      return editWords(subject);
    case "tool":
      return title.endsWith("?") && isPlain(title, maxOwnWords)
        ? title
        : toolWords(subject.name, subject.input);
  }
}

interface StartNames {
  project: string;
  projectName(id: string): string | undefined;
  computerName(id: string): string | undefined;
}

export function startApproval(subject: ApprovalSubject, names: StartNames) {
  if (subject.kind !== "tool") return;
  const match = /^(?:whaleshark[._]|mcp__whaleshark__)(session|subagent)_start$/u.exec(
    subject.name,
  );
  if (!match) return;
  const fields = toolFields(subject.input);
  const { computer, project } = fields;
  if (typeof computer !== "string" || !computer || computer === "any") return;
  if (project !== undefined && typeof project !== "string") return;
  const child = match[1] === "subagent";
  if (child && project !== undefined) return;
  const id = project ?? names.project;
  const where = names.computerName(computer) || computer;
  const folder = names.projectName(id) || id;
  const words = `Start a ${child ? "subagent" : "session"} in ${folder} on ${where}?`;
  fields.computer = where;
  if (project !== undefined) fields.project = folder;
  return {
    subject: { ...subject, input: JSON.stringify(fields) },
    asks: isPlain(words, maxRequestTitleLength) ? words : undefined,
  };
}

interface OwnNames {
  /** The title of a tool of ours, or undefined when we have none with that name. */
  toolTitle(tool: string): string | undefined;
  /** The name of a thread of the project that the asking session belongs to. */
  threadTitle(id: string): string | undefined;
  /** Replaces secrets, of which a cut name would show a part. */
  scrub(text: string): string;
}

/** The field with the id of a thread, and the question for its name. */
const threadTools: Record<string, { field: string; words: (name: string) => string }> = {
  mission_start_session: { field: "part", words: (name) => `Start the thread “${name}”?` },
  mission_follow_up: { field: "thread", words: (name) => `Write to the thread “${name}”?` },
};

const shownName = (name: string | undefined) =>
  name !== undefined && isPlain(name, Infinity) ? cutString(name, maxName) : undefined;

/** The input with another value in one field. All else stays to the letter, with its escapes. */
function withField(input: string, key: string, old: string, value: string): string {
  const field = (text: string) => `${JSON.stringify(key)}:${JSON.stringify(text)}`;
  return input.includes(field(old))
    ? input.replace(field(old), () => field(value))
    : JSON.stringify({ ...toolFields(input), [key]: value });
}

/** What one of our own tools does, in plain words, and its input with the name of a thread. */
export function ownApproval(subject: ApprovalSubject, names: OwnNames) {
  if (subject.kind !== "tool") return;
  const tool = ownToolName(subject.name);
  const title = tool && names.toolTitle(tool);
  if (!tool || !title) return;
  const general = `${title}?`;
  const about = Object.hasOwn(threadTools, tool) ? threadTools[tool] : undefined;
  if (!about || subject.input === null) return { subject, asks: general };
  const { [about.field]: id, title: wanted } = toolFields(subject.input);
  if (typeof id === "string") {
    const title = names.threadTitle(id);
    if (title === undefined) return { subject, asks: general };
    const thread = names.scrub(title);
    const name = shownName(thread);
    return {
      subject: { ...subject, input: withField(subject.input, about.field, id, thread) },
      asks: name === undefined ? general : about.words(name),
    };
  }
  const isNew = tool === "mission_start_session" && id === undefined && typeof wanted === "string";
  const name = isNew ? shownName(names.scrub(withThreadTitles(wanted))) : undefined;
  return { subject, asks: name === undefined ? general : `Start a new thread, “${name}”?` };
}

/** What an approval asks, as one question that never says less than what a yes allows. */
export function askWords(
  { subject, title, message }: Pick<Approval, "subject" | "title" | "message">,
  { folder, more, replacesFile }: RequestContext = {},
): string {
  if (message) return title;
  if (more) return subject.kind === "command" ? plainCommandWords : "Allow this?";
  if (replacesFile && subject.kind === "edit")
    return `Replace all of ${fileName(subject.changes[0]?.path ?? "") ?? "this file"}?`;
  return subjectWords(subject, title, folder);
}
