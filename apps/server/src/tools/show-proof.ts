import {
  maxPathLength,
  pageIdSchema,
  proofAdviceSchema,
  proofTitleSchema,
} from "@whaleshark/protocol";
import { z } from "zod";
import { defineTool, textInput } from "./catalogue.ts";

const picture = textInput(maxPathLength).optional();

const proofInput = z
  .strictObject({
    title: proofTitleSchema.describe("What it is, in a few words, such as Pairing a phone."),
    recommend: proofAdviceSchema.describe(
      "What you recommend, in one sentence, such as Take it: the phone is found by itself.",
    ),
    picture: picture.describe(
      "A PNG, JPEG, GIF or WebP file in the session's folder, or a screenshot id returned by a device or browser capture.",
    ),
    before: picture.describe(
      "The same screen before the change, given like picture. Give after too.",
    ),
    after: picture.describe("The screen after it, at the same size."),
    recording: textInput(64).optional().describe("The recording id that record_stop returned."),
    page: pageIdSchema.optional().describe("The page id of a prototype that show_page returned."),
  })
  .refine(
    ({ picture, before, after, page, recording }) =>
      (before === undefined) === (after === undefined) &&
      [picture, before, page, recording].filter((each) => each !== undefined).length === 1,
  );

export const showProof = defineTool({
  name: "show_proof",
  title: "Show finished work",
  description:
    "Show the person what you built, as a card with your recommendation. They open it large, mark places and send you their notes in one message. Call it once at the end of work that can be seen. Give one of: a recording for what moves or takes several steps, made with record_start and under a minute; before and after for one changed screen; a picture for one new screen; a page for a prototype to try. Show only what changed, with made-up data. For what cannot be seen, write one plain sentence and show no card. Files are copied. Then do not repeat the card in your reply.",
  area: "messages",
  core: true,
  askFirst: false,
  needsTurn: false,
  input: proofInput,
  invalidInput:
    "invalid_params: Give a title of 1 to 80 characters, recommend with 1 to 300 characters, each on one line, and exactly one of recording, picture, before with after, or page.",
  run: ({ session, input, sessions, signal, screenshots, recordings }) =>
    sessions.showProof(session, input, signal, { screenshots, recordings }),
});
