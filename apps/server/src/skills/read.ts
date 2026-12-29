import { constants } from "node:fs";
import { open, readdir, stat, type FileHandle } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  agentCommandSchema,
  errorCode,
  maxCommandDescriptionLength,
  maxCommands,
  maxMessageLength,
  messageTextSchema,
  type AgentCommand,
  type SkillsListResult,
} from "@whaleshark/protocol";
import { plainText } from "../clean-text.ts";
import { isSystemError } from "../exit.ts";
import { MethodError } from "../method-error.ts";
import { readSkillFile, skillBody } from "./skill-file.ts";
import type { AgentSkills } from "./folders.ts";

const file = "SKILL.md";
const maxDepth = 4;
const maxFolders = 2000;
/** The fields that name a skill stand at the start of its file. */
const startBytes = 16 * 1024;
/** Enough for four UTF-8 bytes per character and the metadata preview. */
const maxFileBytes = 4 * maxMessageLength + startBytes;

type Naming = Pick<AgentSkills, "namedByFolder" | "prefix">;

function commandOf(folder: string, text: string, { namedByFolder, prefix = "" }: Naming) {
  const { name, description, forPeople } = readSkillFile(text);
  if (!forPeople) return;
  return agentCommandSchema.safeParse({
    name: prefix + ((!namedByFolder && name) || basename(folder)),
    description: description ? plainText.line(description, maxCommandDescriptionLength) : null,
    hint: null,
    skill: true,
  }).data;
}

async function readBytes(handle: FileHandle, limit: number) {
  const buffer = Buffer.alloc(limit);
  let total = 0;
  while (total < limit) {
    const { bytesRead } = await handle.read(buffer, total, limit - total, total);
    if (!bytesRead) break;
    total += bytesRead;
  }
  return buffer.subarray(0, total);
}

function unavailable() {
  return new MethodError(errorCode.notFound, "This skill is no longer available to read here.");
}

async function instructions(handle: FileHandle, folder: string, how: Naming, name: string) {
  const before = await handle.stat();
  const tooLarge = () =>
    new MethodError(errorCode.tooLarge, "This skill is too long to insert in a message.");
  if (before.size > maxFileBytes) throw tooLarge();
  const bytes = await readBytes(handle, before.size + 1);
  const after = await handle.stat();
  if (
    bytes.length !== before.size ||
    after.size !== before.size ||
    after.mtimeMs !== before.mtimeMs
  )
    throw new MethodError(errorCode.changed, "The skill changed while it was read. Try again.");
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new MethodError(errorCode.failed, "The skill file must be valid UTF-8 text.");
  }
  if (source.includes("\0"))
    throw new MethodError(errorCode.failed, "The skill file contains binary data.");
  if (commandOf(folder, source, how)?.name !== name) throw unavailable();
  const body = skillBody(source);
  if (!body.trim()) throw new MethodError(errorCode.failed, "This skill has no instructions.");
  if (!messageTextSchema.safeParse(body).success) throw tooLarge();
  return body;
}

async function discover(folders: readonly string[], how: Naming, requested?: string) {
  const skills = new Map<string, AgentCommand>();
  let left = maxFolders;
  let text: string | undefined;
  let failure: MethodError | undefined;

  function failed(error: unknown) {
    if (error instanceof MethodError) throw error;
    if (isSystemError(error) && error.code === "ENOENT") return undefined;
    failure ??= new MethodError(errorCode.failed, "Could not read the local skills. Try again.");
    if (requested !== undefined) throw failure;
    return undefined;
  }

  const visit = async (folder: string) => {
    const flags = constants.O_RDONLY | constants.O_NONBLOCK;
    const handle = await open(join(folder, file), flags);
    try {
      const info = await handle.stat();
      if (!info.isFile()) return false;
      const start = await readBytes(handle, Math.min(startBytes, info.size));
      const skill = commandOf(folder, start.toString("utf8"), how);
      if (skill && !skills.has(skill.name)) {
        skills.set(skill.name, skill);
        if (skill.name === requested) text = await instructions(handle, folder, how, requested);
      }
      return true;
    } finally {
      await handle.close();
    }
  };

  const search = async (folder: string, depth: number): Promise<void> => {
    if (skills.size >= maxCommands || left-- <= 0) return;
    if (depth > 0 && ((await visit(folder).catch(failed)) || depth === maxDepth)) return;
    const entries = await readdir(folder, { withFileTypes: true }).catch(failed);
    if (!entries) return;
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (text !== undefined || skills.size >= maxCommands || left <= 0) break;
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const path = join(folder, entry.name);
      const item = entry.isSymbolicLink() ? await stat(path).catch(failed) : entry;
      if (item?.isDirectory()) await search(path, depth + 1);
    }
  };

  for (const folder of new Set(folders)) {
    if (text !== undefined) break;
    await search(folder, 0);
  }
  return { skills, text, failure };
}

/** An incomplete search can supply names for invocation but cannot confirm which file wins. */
export async function listSkills(
  folders: readonly string[],
  how: Naming,
): Promise<SkillsListResult> {
  const { skills, failure } = await discover(folders, how);
  const listed = [...skills.values()].sort((a, b) => a.name.localeCompare(b.name));
  if (failure) {
    if (!listed.length) throw failure;
    return { skills: listed, localFailure: failure.message };
  }
  return { skills: listed.map((skill) => ({ ...skill, canInsertText: true })) };
}

/** The skills in the folders, by name. Of two with one name, the one in the earlier folder. */
export async function readSkills(folders: readonly string[], how: Naming): Promise<AgentCommand[]> {
  return (await listSkills(folders, how)).skills;
}

export async function readSkillText(folders: readonly string[], how: Naming, name: string) {
  const { text } = await discover(folders, how, name);
  if (text === undefined) throw unavailable();
  return text;
}
