import { conversationHeldText } from "@whaleshark/protocol";
import { describeExit } from "./agent-process.ts";

/** The error of a failed turn whose adapter gave no error text. */
export const noErrorGiven = "The agent reported that the turn failed, and gave no reason";

/** What a shell that started the agent exits with when the agent gets SIGKILL: 128 and the signal. */
const sigkillAsExitCode = 137;

/** The text of a failed turn whose agent's process ended during it. */
export function unexpectedExit(exit: { code: number | null; signal: string | null }): string {
  const cause = describeExit(exit);
  return exit.signal === "SIGKILL" || exit.code === sigkillAsExitCode
    ? `The agent was stopped from outside, most likely because the computer ran out of memory (${cause})`
    : `The agent stopped unexpectedly with ${cause}`;
}

const maxOwnLength = 200;

const agentKilled = /^The agent was stopped from outside, /u;
const agentStopped = /^The agent stopped unexpectedly with /u;

type Sentence = (computer: string) => string;

export const conversationHeld =
  /\b(?:already has an active writer|(?:session|thread|conversation)(?: id)?(?: [\w-]+)? is (?:already in use|locked by another process))\b/iu;
const causes: [RegExp, Sentence][] = [
  [conversationHeld, () => conversationHeldText],
  [
    /\b(?:out of memory|heap limit|OutOfMemoryError|ENOMEM|cannot allocate memory)\b/iu,
    (computer) => `The agent stopped: it ran out of memory on ${computer}.`,
  ],
  [
    /\b(?:no space left on device|ENOSPC)\b/iu,
    (computer) => `The agent stopped: the disk of ${computer} is full.`,
  ],
  [
    /\b(?:prompt is too long|context_length_exceeded|(?:maximum|exceeds?(?: the)?) context (?:length|window)|context window (?:exceeded|is full))\b/iu,
    () => "The agent stopped: the conversation is too long for this model.",
  ],
  [
    /\b(?:insufficient_quota|insufficient (?:credits?|balance|funds)|credit balance is too low|payment required)\b/iu,
    () => "The agent stopped: its account has no credit left.",
  ],
  [
    /\b(?:model_not_found|(?:unknown|unsupported) model|model (?:\S+ )?(?:not found|does not exist|is not (?:available|supported)))\b/iu,
    () => "The agent stopped: this model is not available.",
  ],
  [
    /\b(?:rate_limit_error|rate_limit_exceeded|too many requests)\b/iu,
    () => "The agent stopped: it sent its service too many requests in a short time.",
  ],
  [
    /\b(?:overloaded(?:_error)?|service unavailable|at capacity)\b/iu,
    () => "The agent stopped: its service is too busy right now.",
  ],
  [
    /\b(?:internal server error|bad gateway|gateway timeout)\b/iu,
    () => "The agent stopped: its service has a problem right now.",
  ],
  [
    /\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|fetch failed|network error|stream disconnected|connection (?:error|refused|reset|timed out))\b/iu,
    () => "The agent stopped: it could not reach its service. Check the internet connection.",
  ],
];

/** The sentences that Whaleshark writes itself start with one of these and hold no code. */
function isPlain(words: string, name: string): boolean {
  return (
    words.length <= maxOwnLength &&
    [name, "The agent", "Whaleshark"].some((start) => words.startsWith(`${start} `)) &&
    !/[\p{Cc}{}<>[\]\\/_=`]/u.test(words)
  );
}

/**
 * Why a turn failed, in one plain sentence, or undefined when the agent's words do not say it for
 * certain. `computer` is the name that people see.
 */
export function failureInWords(
  words: string,
  { name, computer }: { name: string; computer: string },
): string | undefined {
  if (words === noErrorGiven) return "The agent stopped and gave no reason.";
  if (agentKilled.test(words))
    return `The agent was stopped, most likely because ${computer} ran out of memory.`;
  const cause = causes.find(([pattern]) => pattern.test(words));
  if (cause) return cause[1](computer);
  if (agentStopped.test(words)) return "The agent stopped unexpectedly.";
  if (!isPlain(words, name)) return undefined;
  return /[.!?]$/u.test(words) ? words : `${words}.`;
}
