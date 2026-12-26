import {
  plainCommandWords,
  type ApprovalSubject,
  type FileChange,
  type RequestDetails,
} from "@whaleshark/protocol";
import { commandSentence } from "./command-words.ts";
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
  try {
    const value = (JSON.parse(input ?? "") as Record<string, unknown> | null)?.[key];
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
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

/** What an approval asks, as one question that never says less than what a yes allows. */
export function askWords(
  { subject, title }: Pick<Approval, "subject" | "title">,
  { folder, more, replacesFile }: RequestContext = {},
): string {
  if (more) return subject.kind === "command" ? plainCommandWords : "Allow this?";
  if (replacesFile && subject.kind === "edit")
    return `Replace all of ${fileName(subject.changes[0]?.path ?? "") ?? "this file"}?`;
  return subjectWords(subject, title, folder);
}
