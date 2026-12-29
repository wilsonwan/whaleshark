import {
  agentIdSchema,
  maxBaseNameBytes,
  maxBranchNameBytes,
  maxModelIdLength,
  maxPathLength,
  maxSuggestionLineLength,
  maxThinkingLevelIdLength,
  missionIdSchema,
  missionLimits,
  modelIdSchema,
  thinkingLevelIdSchema,
  withThreadTitles,
} from "@whaleshark/protocol";
import { z } from "zod";
import { cutString } from "../item-size.ts";
import { textInput } from "./catalogue.ts";
import { branchName, tool } from "./session-tools.ts";

/** The most threads that one call suggests. */
const maxSuggested = 4;

const line = (max: number) => textInput(max).regex(/^[^\p{Cc}]*\S[^\p{Cc}]*$/u);

/** What a thread starts with, beside its title and its message. */
export const startChoices = {
  agent: agentIdSchema.optional(),
  model: modelIdSchema.max(maxModelIdLength).optional(),
  thinkingLevel: thinkingLevelIdSchema.max(maxThinkingLevelIdLength).optional(),
  folder: textInput(maxPathLength).optional(),
  worktree: z.boolean().optional(),
  baseBranch: branchName(maxBaseNameBytes).optional(),
  branch: branchName(maxBranchNameBytes).optional(),
};

const suggestedThread = z.strictObject({
  thread: missionIdSchema.length(22).optional(),
  title: line(missionLimits.partTitle),
  about: line(maxSuggestionLineLength),
  text: textInput(missionLimits.detail).regex(/\S/u),
  ...startChoices,
});

export const suggestTool = tool({
  name: "mission_suggest",
  area: "projects",
  title: "Suggest threads",
  description:
    "For the coordinator of a project: suggest threads, and start none. Give threads, a list of 1 to 4, each with title, about (one line for the card) and text (the whole task). The person sees a card in the chat, and starts a thread there or says yes. text is like that of mission_start_session. folder takes the name or the id of a folder of the project. The card also takes over what you suggested before and what still waits. Give thread, the id of one that has not started, to change it in place of making another; for one that the person turned down only when they ask for it. mission_part with dropped takes a suggestion back.",
  input: z.strictObject({ threads: z.array(suggestedThread).min(1).max(maxSuggested) }),
  async run(server, caller, { threads }) {
    const { id } = server.missions.coordinated(caller);
    const folders = threads.map(({ folder, thread }) =>
      server.missions.folderNamed(id, folder, thread),
    );
    const plain = (text: string, max: number) =>
      cutString(server.scrub(caller, withThreadTitles(text)), max);
    const rows = await server.missions.suggestions.suggest(
      id,
      caller,
      threads.map(({ thread, title, about, text, ...choices }, index) => ({
        thread,
        title: plain(title, missionLimits.partTitle),
        task: server.forwarded(caller, withThreadTitles(text), missionLimits.detail),
        start: { about: plain(about, maxSuggestionLineLength), ...choices, folder: folders[index] },
      })),
    );
    return { threads: rows.map((row) => ({ ...row, title: cutString(row.title, 60) })) };
  },
});
