import type { AcpSignInCheck } from "./acp-hooks.ts";
import { signedOutError } from "./signed-out.ts";

export const acpTexts = {
  contextRefused: "Copilot could not confirm the context window, model and effort.",
  notInstalled: (name: string) =>
    `${name} is not installed on this connection. Install it, then send the message again.`,
  unreadableVersion: (name: string) =>
    `Whaleshark could not read the version of ${name}, so it did not start it. Check that ${name} runs, then send the message again.`,
  tooOld: (name: string, found: string, minimum: string) =>
    `${name} ${found} is older than ${minimum}, the oldest version Whaleshark supports. Update ${name}, then send the message again.`,
  untrusted: (name: string) =>
    `${name} cannot run in a folder that is not trusted yet. Trust the folder, then send the message again.`,
  protocolVersion: (name: string) =>
    `${name} speaks a version of the Agent Client Protocol that Whaleshark does not support.`,
  didNotStart: (name: string) => `${name} did not start.`,
  noResume: (name: string) =>
    `${name} cannot continue a conversation, so Whaleshark cannot run it.`,
  signedOutTurn: signedOutError,
  unreadableAnswer: (name: string) => `${name} gave an answer that Whaleshark cannot read.`,
  unconfirmed: (name: string, mode: string, policy: string) =>
    `${name} could not confirm ${mode}. It reported ${policy}.`,
  modeUnavailable: (name: string) => `${name} does not offer this mode now.`,
  modeChanged: (name: string) =>
    `${name} changed its permission mode. Whaleshark is restoring the session’s mode.`,
  unshown: (name: string) => `${name} asked a question Whaleshark cannot show.`,
  overflow: (name: string) => `${name} exceeded the limit for open requests.`,
  conversationGone: (name: string) => `${name} no longer has this conversation.`,
  didNotAnswer: (name: string) => `${name} did not answer in time.`,
  modelRefused: (name: string) => `${name} could not confirm this model and thinking level.`,
  noCompact: (name: string) => `${name} has not offered its compaction command in this session.`,
  hidden: (name: string) =>
    `Whaleshark sets this for ${name} itself. Use the session's controls instead.`,
  noImage: (name: string) => `${name} cannot take images in this session.`,
  noAudio: (name: string) => `${name} cannot take recordings in this session.`,
  attachment: (name: string) => `Whaleshark could not prepare an attachment for ${name}.`,
  tooLarge: "The message is too large to send. Try fewer or smaller images.",
  modelSwitch: (name: string) => `${name} does not switch its model through Whaleshark yet`,
  permissionNotGranted: (name: string) =>
    `${name} asked for a permission that Whaleshark could not grant once, so it was refused.`,
  maxTokens: (name: string) => `${name} stopped: the reply reached the model's output limit.`,
  maxTurnRequests: (name: string) =>
    `${name} stopped: the turn reached its limit of model requests.`,
  noAnswer: (name: string) => `${name} gave no answer. Send your message again.`,
  refusal: (name: string) => `${name} refused to continue.`,
  unknownStopReason: (name: string) => `${name} stopped for a reason Whaleshark does not know.`,
  missing: (name: string) =>
    `${name} is not installed on this connection. Install it, then check again.`,
  unknownVersion: (name: string) =>
    `Whaleshark could not read the version of ${name}. Check that ${name} runs, then check again.`,
  outdated: (name: string, found: string, minimum: string) =>
    `${name} ${found} is older than ${minimum}, the oldest version Whaleshark supports. Update ${name}, then check again.`,
  signedOut: (name: string) => `You are not signed in to ${name}.`,
  unknownSignIn: (name: string, program: string, check: AcpSignInCheck) =>
    `Whaleshark could not tell whether you are signed in to ${name}. Check that \`${[program, ...check.args].join(" ")}\` runs, then check again.`,
};

export function markedText(text: string): string {
  return text.replace(
    /(?!\r\n|\n|\t)[\p{Cc}\p{Cf}]/gu,
    (character) => `[U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`,
  );
}
