import {
  missionIdSchema,
  missionLimits,
  maxPathLength,
  withThreadTitles,
} from "@whaleshark/protocol";
import { z } from "zod";
import { cutString } from "../item-size.ts";
import { textInput } from "./catalogue.ts";
import { checkValues, tool } from "./session-tools.ts";

export const folderTool = tool({
  name: "mission_folder",
  area: "projects",
  title: "Ask for a folder for one thread",
  description:
    "For the coordinator of a project: ask the person whether one thread may work in a folder of this computer that the project does not have. Give title for a new thread, or thread, the id of one that was started before and needs one more folder. text is the whole task, or the message to that thread. paths are full paths. When several fit what the person said, give all of them, the best first: the person allows one. Nothing starts now. The person sees a card, and only their yes starts the thread there, or sends the text to it. No other thread gets the folder. A new thread gets a worktree where the folder has Git, unless worktree is false. mission_ask with close takes it back.",
  input: z
    .strictObject({
      title: textInput(missionLimits.partTitle)
        .regex(/^[^\p{Cc}]*\S[^\p{Cc}]*$/u)
        .optional(),
      thread: missionIdSchema.length(22).optional(),
      text: textInput(missionLimits.detail).regex(/\S/u),
      paths: z
        .array(textInput(maxPathLength).regex(/^(?:~\/|\/)/))
        .min(1)
        .max(missionLimits.askFolders),
      worktree: z.boolean().optional(),
    })
    .refine(({ title, thread }) => (title === undefined) !== (thread === undefined))
    .refine(({ title, worktree }) => title !== undefined || worktree === undefined),
  async run(server, caller, { title, text, paths, ...input }) {
    const { id } = server.missions.coordinated(caller);
    checkValues(server, caller, paths);
    const ask = await server.missions.folderAsks.propose(id, {
      ...input,
      title:
        title && cutString(server.scrub(caller, withThreadTitles(title)), missionLimits.partTitle),
      text: server.forwarded(caller, withThreadTitles(text), missionLimits.detail),
      paths,
    });
    return { ask };
  },
});
