import { constants, type Dirent } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  agentCommandSchema,
  maxCommandDescriptionLength,
  maxCommands,
  type AgentCommand,
} from "@whaleshark/protocol";
import { plainText } from "../clean-text.ts";
import { readSkillFile } from "./skill-file.ts";
import type { AgentSkills } from "./folders.ts";

const file = "SKILL.md";
const maxDepth = 4;
const maxFolders = 2000;
/** The fields that name a skill stand at the start of its file. */
const startBytes = 16 * 1024;

async function startOf(path: string): Promise<string | undefined> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => undefined);
  if (!handle) return undefined;
  try {
    if (!(await handle.stat()).isFile()) return undefined;
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(startBytes), 0, startBytes, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function isFolder(entry: Dirent, path: string) {
  if (!entry.isSymbolicLink()) return entry.isDirectory();
  return (await stat(path).catch(() => undefined))?.isDirectory() ?? false;
}

/** The skills in the folders, by name. Of two with one name, the one in the earlier folder. */
export async function readSkills(
  folders: readonly string[],
  { namedByFolder, prefix = "" }: Pick<AgentSkills, "namedByFolder" | "prefix">,
): Promise<AgentCommand[]> {
  const skills = new Map<string, AgentCommand>();
  let left = maxFolders;

  const add = (folder: string, text: string) => {
    const { name, description, forPeople } = readSkillFile(text);
    if (!forPeople) return;
    const skill = agentCommandSchema.safeParse({
      name: prefix + ((!namedByFolder && name) || basename(folder)),
      description: description ? plainText.line(description, maxCommandDescriptionLength) : null,
      hint: null,
      skill: true,
    });
    if (skill.success && !skills.has(skill.data.name)) skills.set(skill.data.name, skill.data);
  };

  const search = async (folder: string, depth: number): Promise<void> => {
    if (skills.size >= maxCommands || left-- <= 0) return;
    if (depth > 0) {
      const text = await startOf(join(folder, file));
      if (text !== undefined) return add(folder, text);
      if (depth === maxDepth) return;
    }
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const path = join(folder, entry.name);
      if (await isFolder(entry, path)) await search(path, depth + 1);
    }
  };

  for (const folder of new Set(folders)) await search(folder, 0);
  return [...skills.values()].sort((a, b) => a.name.localeCompare(b.name));
}
