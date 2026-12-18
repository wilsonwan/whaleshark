import { maxSecretLabelLength, maxSecretReasonLength } from "@whaleshark/protocol";
import { z } from "zod";
import { maxGivenSecrets } from "../given-secrets.ts";
import { maxOpenRequests } from "../requests.ts";
import { defineTool, textInput } from "./catalogue.ts";

export const secretRefusedText = "The user refused to give the secret.";
export const secretOpenText =
  "A secret request is already open in this session. Wait for it to end before asking again.";
export const tooManySecretsText = `This session has asked for too many secrets: at most ${maxGivenSecrets} are given to one agent session. The agent must be started again to ask for more.`;
export const tooManyOpenRequestsText = `Too many requests are open: at most ${maxOpenRequests} wait for an answer at once. Ask again once one is answered.`;

export const askForSecret = defineTool({
  name: "ask_for_secret",
  title: "Ask the user for a secret",
  description:
    "Asks the user for a secret you need, such as a token for a package registry, and waits while a person types it into their client. Give what the secret is as the label, and why you need it as the reason. Returns the secret exactly as given, as the result's only text. The person may refuse, which is a tool error. At most one request waits at a time. Works only during a turn. Use the secret at once where it is needed, such as in the command that takes it, and never repeat it in a message, a file or another tool's input.",
  area: "secrets",
  input: z.object({
    label: textInput(maxSecretLabelLength),
    reason: textInput(maxSecretReasonLength).optional(),
  }),
  core: false,
  askFirst: false,
  needsTurn: true,
  run: ({ session, input, sessions, signal }) =>
    sessions.askForSecret(
      session,
      { label: input.label.replace(/\p{Cc}/gu, " "), reason: input.reason ?? null },
      signal,
    ),
});
