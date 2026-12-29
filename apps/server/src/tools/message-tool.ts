import { z } from "zod";
import { maxReportLength } from "../missions/words.ts";
import { activeSender, sender } from "../sessions.ts";
import { textInput } from "./catalogue.ts";
import { tool } from "./session-tools.ts";

export const messageTool = tool({
  name: "mission_message",
  area: "projects",
  title: "Write to another project",
  description:
    "For the coordinator of a project: write to the coordinator of another project on this computer. Use it when the person asks for it, or to answer a message from another project. The person sees the exact words and says yes or no, unless they always allow it between the two. project is the name as the person said it, or an id, and text the whole message, which holds all that the other project needs to know. It returns whether the message was sent. With denied, the person said no: do not try again unless they ask. With waits, that project is paused and reads it when it goes on. An answer comes here as news.",
  input: z.strictObject({
    project: textInput(200).regex(/\S/u),
    text: textInput(maxReportLength).regex(/\S/u),
  }),
  askFirst: true,
  asksPerson: true,
  run: (server, caller, message, signal, _resolved, _started, sessions) =>
    server.missions.messages.send(caller, message, async (card) => {
      const answer = await sessions.askForApproval(caller, card, signal);
      activeSender({ [sender]: { session: caller, signal } });
      return answer;
    }),
});
