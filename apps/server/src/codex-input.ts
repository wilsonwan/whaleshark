import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { maxCommandDescriptionLength, maxCommands, type AgentCommand } from "@whaleshark/protocol";
import type { AdapterAttachment } from "./adapter.ts";
import { readCommands } from "./agent-commands.ts";
import { isFields, type Fields } from "./codex-rpc.ts";
import type { TextCleaner } from "./clean-text.ts";

const browserAdvice =
  "Your own browser control may be unavailable in this session, so check it once before promising to use it. " +
  "If it reports that the browser access host is unavailable, do not try workarounds. " +
  "Instead, tell the person at once that opening the ChatGPT app on that computer may help " +
  "and offer Whaleshark's browser tools meanwhile if available.";

export function sessionInstructions(answer: Fields | undefined): string {
  const configured = isFields(answer?.config) ? answer.config.developer_instructions : undefined;
  return typeof configured === "string" && configured
    ? configured + "\n\n" + browserAdvice
    : browserAdvice;
}

export class UnavailableSkillError extends Error {}

export interface Skills {
  commands: AgentCommand[];
  paths: Map<string, string>;
  disabled: Set<string>;
}

export function readSkills(
  answer: unknown,
  folder: string,
  clean: TextCleaner,
  drop: (reason: string) => void,
): Skills {
  const entry =
    isFields(answer) && Array.isArray(answer.data)
      ? (answer.data.find((row: unknown) => isFields(row) && row.cwd === folder) as unknown)
      : undefined;
  if (!isFields(entry) || !Array.isArray(entry.skills))
    throw new Error("Codex did not list skills for this folder");
  const commands: AgentCommand[] = [];
  const disabled = new Set<string>();
  const paths = new Map<string, string>();
  for (const skill of entry.skills) {
    if (!isFields(skill)) continue;
    if (skill.enabled === false && typeof skill.name === "string") disabled.add(skill.name);
    if (skill.enabled !== true) continue;
    const { name, path, description } = skill;
    if (
      typeof path !== "string" ||
      !isAbsolute(path) ||
      path.includes("\0") ||
      Buffer.byteLength(path) > 4096
    )
      continue;
    const [command] =
      readCommands(
        [
          {
            name,
            description:
              typeof description === "string" && description !== ""
                ? clean.line(description, maxCommandDescriptionLength)
                : null,
            hint: null,
            skill: true,
          },
        ],
        drop,
      ) ?? [];
    if (!command || paths.has(command.name)) continue;
    commands.push(structuredClone(command));
    paths.set(command.name, structuredClone(path));
    if (commands.length === maxCommands) break;
  }
  return { commands, paths, disabled };
}

export const skillWords = /(?<=^|\s)\/([^\s]+)/gu;

export async function codexInput(
  text: string,
  attachments: readonly AdapterAttachment[],
  paths: ReadonlyMap<string, string>,
  model: { images: boolean | undefined; audio: boolean } | undefined,
  context = "",
): Promise<Fields[]> {
  const called = new Map<string, string>();
  const named = text.replace(skillWords, (written, name: string) => {
    const path = paths.get(name);
    if (path === undefined) return written;
    called.set(name, path);
    return "$" + name;
  });
  const lines = [context + named];
  const blocks: Fields[] = [];
  for (const attachment of attachments) {
    if (attachment.kind === "image" && model?.images === false)
      throw new Error(`The selected Codex model cannot read the image ${attachment.name}`);
    if (attachment.kind === "audio" && model?.audio !== true)
      throw new Error(`The selected Codex model cannot hear the recording ${attachment.name}`);
    try {
      if (!isAbsolute(attachment.path) || !(await stat(attachment.path)).isFile())
        throw new Error();
      await access(attachment.path, constants.R_OK);
    } catch {
      throw new Error(`Whaleshark could not read the attachment ${attachment.name}`);
    }
    if (attachment.kind === "file") lines.push(`Attached file: ${attachment.path}`);
    else if (attachment.kind === "audio")
      blocks.push({ type: "localAudio", path: attachment.path });
    else blocks.push({ type: "localImage", path: attachment.path });
  }
  const written = lines.filter((line) => line !== "").join("\n");
  if (written !== "") blocks.unshift({ type: "text", text: written, text_elements: [] });
  for (const [name, path] of called) blocks.push({ type: "skill", name, path });
  return blocks;
}
